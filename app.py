import base64, io, json, os, re, uuid, subprocess
from threading import Lock
import cv2
import mediapipe as mp
import numpy as np
from flask import Flask, jsonify, render_template, request, redirect, url_for, flash, send_from_directory
from PIL import Image, ImageChops, ImageOps

BASE = os.path.dirname(os.path.abspath(__file__))
UPLOAD_DIR = os.path.join(BASE, "uploads")
OUTPUT_DIR = os.path.join(BASE, "outputs")
GARMENT_DIR = os.path.join(BASE, "static", "garments")
ENGINE = os.path.join(BASE, "engine", "tryon_engine.exe" if os.name == "nt" else "tryon_engine")
os.makedirs(UPLOAD_DIR, exist_ok=True)
os.makedirs(OUTPUT_DIR, exist_ok=True)

app = Flask(__name__)
app.secret_key = "change-this-for-production"
POSE_LOCK = Lock()
POSE_ESTIMATOR = None

GARMENTS = [
    {"id": "blue_tshirt", "name": "Blue T-shirt", "file": "blue_tshirt.png"},
    {"id": "red_tshirt", "name": "Red T-shirt", "file": "red_tshirt.png"},
    {"id": "black_jacket", "name": "Black Jacket", "file": "black_jacket.png"},
    {"id": "formal_white", "name": "Modern Formal - White", "file": "formal_white.png", "category": "FORMAL"},
    {"id": "blue_checks", "name": "Blue Check Shirt", "file": "blue_checks.png", "category": "CHECKS"},
    {"id": "burgundy_checks", "name": "Burgundy Check Shirt", "file": "burgundy_checks.png", "category": "CHECKS"},
]

def ensure_engine():
    if os.path.exists(ENGINE):
        return True
    source = os.path.join(BASE, "engine", "main.cpp")
    os.makedirs(os.path.dirname(ENGINE), exist_ok=True)
    compilers = [os.environ.get("CXX"), "clang++", "g++"]
    errors = []
    for compiler in dict.fromkeys(name for name in compilers if name):
        try:
            subprocess.run(
                [compiler, "-std=c++17", "-O2", source, "-o", ENGINE],
                check=True, capture_output=True, text=True
            )
            return True
        except (FileNotFoundError, subprocess.CalledProcessError) as exc:
            errors.append(f"{compiler}: {getattr(exc, 'stderr', '') or exc}")
    app.logger.warning("Could not compile the C++ layout engine; using the Python fallback. %s", "; ".join(errors))
    return False


def calculate_torso_box(person_width, person_height, garment_width, garment_height):
    width = max(1, int(person_width * 0.48))
    height = max(1, width * garment_height // max(1, garment_width))
    height = min(height, int(person_height * 0.52))
    width = max(1, height * garment_width // max(1, garment_height))
    x = (person_width - width) // 2
    y = int(person_height * 0.24)
    y = min(y, max(0, person_height - height))
    return x, y, width, height


def estimate_body_fit(person, garment):
    global POSE_ESTIMATOR
    rgb_image = np.asarray(person.convert("RGB"))
    with POSE_LOCK:
        if POSE_ESTIMATOR is None:
            POSE_ESTIMATOR = mp.solutions.pose.Pose(
                static_image_mode=True,
                model_complexity=1,
                enable_segmentation=True,
                min_detection_confidence=0.5,
            )
        result = POSE_ESTIMATOR.process(rgb_image)

    if result.pose_landmarks is None:
        return None, result.segmentation_mask

    landmarks = result.pose_landmarks.landmark
    pose_landmark = mp.solutions.pose.PoseLandmark
    left = landmarks[pose_landmark.LEFT_SHOULDER.value]
    right = landmarks[pose_landmark.RIGHT_SHOULDER.value]
    if min(left.visibility, right.visibility) < 0.5:
        return None, result.segmentation_mask

    left_x, left_y = left.x * person.width, left.y * person.height
    right_x, right_y = right.x * person.width, right.y * person.height
    shoulder_width = ((right_x - left_x) ** 2 + (right_y - left_y) ** 2) ** 0.5
    if shoulder_width < max(30, person.width * 0.1):
        return None, result.segmentation_mask

    width = min(person.width, max(1, round(shoulder_width * 1.1)))
    height = max(1, round(width * garment.height / garment.width))
    center_x = (left_x + right_x) / 2
    center_y = (left_y + right_y) / 2
    x = round(center_x - width / 2)
    y = round(center_y - shoulder_width * 0.26)
    x = max(0, min(x, person.width - width))
    y = max(0, min(y, person.height - 1))
    return (x, y, width, height), result.segmentation_mask


def encode_person_mask(segmentation_mask):
    if segmentation_mask is None:
        return None
    alpha = np.clip(segmentation_mask * 255, 0, 255).astype(np.uint8)
    rgba = np.zeros((*alpha.shape, 4), dtype=np.uint8)
    rgba[:, :, :3] = 255
    rgba[:, :, 3] = alpha
    mask_image = Image.fromarray(rgba, "RGBA")
    image_buffer = io.BytesIO()
    mask_image.save(image_buffer, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(image_buffer.getvalue()).decode("ascii")


def clip_garment_to_person(garment, segmentation_mask, x, y):
    if segmentation_mask is None:
        return garment
    mask = np.clip(segmentation_mask * 255, 0, 255).astype(np.uint8)
    person_mask = Image.fromarray(mask, "L")
    garment_mask = person_mask.crop((x, y, x + garment.width, y + garment.height))
    garment.putalpha(ImageChops.multiply(garment.getchannel("A"), garment_mask))
    return garment


def fit_garment_shape(garment):
    source = np.asarray(garment)
    height, width = source.shape[:2]
    x_coords = np.broadcast_to(np.arange(width, dtype=np.float32), (height, width))
    y_coords = np.arange(height, dtype=np.float32)[:, None]
    progress = np.clip((y_coords / max(1, height - 1) - 0.15) / 0.6, 0, 1)
    source_left, source_right = width * 0.30, width * 0.70
    target_left = width * (0.30 - 0.15 * progress)
    target_right = width * (0.70 + 0.15 * progress)
    left_map = x_coords * source_left / target_left
    body_map = source_left + (x_coords - target_left) * (source_right - source_left) / (target_right - target_left)
    right_map = source_right + (x_coords - target_right) * (width - source_right) / (width - target_right)
    map_x = np.where(
        x_coords < target_left,
        left_map,
        np.where(x_coords <= target_right, body_map, right_map),
    ).astype(np.float32)
    map_y = np.broadcast_to(y_coords, (height, width)).copy()
    fitted = cv2.remap(
        source, map_x, map_y, cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0)
    )
    return Image.fromarray(fitted, "RGBA")


def make_garment_opaque(garment):
    alpha = garment.getchannel("A").point(lambda value: 255 if value >= 220 else value)
    garment.putalpha(alpha)
    return garment


def fit_metadata_path(result_name):
    if not re.fullmatch(r"result_[0-9a-f]{32}\.png", result_name):
        return None
    return os.path.join(OUTPUT_DIR, result_name[:-4] + ".json")


def load_fit_metadata(result_name):
    metadata_path = fit_metadata_path(result_name)
    if metadata_path is None or not os.path.isfile(metadata_path):
        return None
    try:
        with open(metadata_path, "r", encoding="utf-8") as metadata_file:
            metadata = json.load(metadata_file)
        if (
            not isinstance(metadata, dict)
            or not re.fullmatch(r"[0-9a-f]{32}\.png", metadata.get("photo_name", ""))
            or not any(g["id"] == metadata.get("garment_id") for g in GARMENTS)
            or not isinstance(metadata.get("fit"), dict)
        ):
            raise ValueError("Invalid fit metadata.")
        return metadata
    except (OSError, ValueError, json.JSONDecodeError):
        app.logger.exception("Could not load fit metadata for %s", result_name)
        return None


@app.route("/estimate-fit", methods=["POST"])
def estimate_fit():
    photo = request.files.get("photo")
    garment_id = request.form.get("garment")
    garment = next((g for g in GARMENTS if g["id"] == garment_id), None)
    if not photo or not photo.filename:
        return jsonify(error="Please choose a photo first."), 400
    if garment is None:
        return jsonify(error="Please select a clothing item."), 400

    try:
        person = ImageOps.exif_transpose(Image.open(photo.stream)).convert("RGB")
        if person.width < 100 or person.height < 100:
            return jsonify(error="Please upload an image at least 100 x 100 pixels."), 400
        person.thumbnail((1200, 1200))
        garment_path = os.path.join(GARMENT_DIR, garment["file"])
        garment_image = Image.open(garment_path).convert("RGBA")
        garment_bounds = garment_image.getchannel("A").getbbox()
        if garment_bounds is None:
            return jsonify(error=f"{garment['name']} image has no visible pixels."), 500
        garment_image = garment_image.crop(garment_bounds)
    except (OSError, ValueError) as exc:
        return jsonify(error=f"Could not read the image: {exc}"), 400

    try:
        fit, segmentation_mask = estimate_body_fit(person, garment_image)
    except RuntimeError:
        app.logger.exception("Pose estimation failed; using the basic starting position.")
        fit = None
        segmentation_mask = None

    detected = fit is not None
    if fit is None:
        fit = calculate_torso_box(
            person.width, person.height, garment_image.width, garment_image.height
        )
    x, y, width, height = fit
    return jsonify(
        detected=detected,
        fit={"x": x, "y": y, "width": width, "height": height},
        person_mask=encode_person_mask(segmentation_mask),
    )


@app.route("/")
def index():
    return render_template(
        "index.html", garments=GARMENTS, edit_result=None, edit_garment=None,
        edit_fit=None, source_photo_url=None
    )

@app.route("/tryon", methods=["POST"])
def tryon():
    photo = request.files.get("photo")
    edit_result = request.form.get("edit_result", "").strip()
    edit_metadata = load_fit_metadata(edit_result) if edit_result else None
    use_saved_photo = edit_metadata is not None and (not photo or not photo.filename)
    garment_id = request.form.get("garment")
    garment = next((g for g in GARMENTS if g["id"] == garment_id), None)
    if edit_result and edit_metadata is None:
        flash("This result can no longer be adjusted. Please upload the photo again.")
        return redirect(url_for("index"))
    if not use_saved_photo and (not photo or not photo.filename):
        flash("Please choose a photo first.")
        return redirect(url_for("index"))
    if garment is None:
        flash("Please select a clothing item.")
        return redirect(url_for("index"))

    try:
        if use_saved_photo:
            photo_name = edit_metadata["photo_name"]
            photo_path = os.path.join(UPLOAD_DIR, photo_name)
            person = Image.open(photo_path).convert("RGBA")
        else:
            person = ImageOps.exif_transpose(Image.open(photo.stream)).convert("RGBA")
        if person.width < 100 or person.height < 100:
            raise ValueError("Please upload an image at least 100 x 100 pixels.")
        # Keep output manageable for browser preview.
        person.thumbnail((1200, 1200))
        if not use_saved_photo:
            photo_name = f"{uuid.uuid4().hex}.png"
            photo_path = os.path.join(UPLOAD_DIR, photo_name)
            person.save(photo_path, "PNG")

        garment_path = os.path.join(GARMENT_DIR, garment["file"])
        garment_image = Image.open(garment_path).convert("RGBA")
        garment_bounds = garment_image.getchannel("A").getbbox()
        if garment_bounds is None:
            raise ValueError(f"{garment['name']} image has no visible pixels.")
        garment_image = garment_image.crop(garment_bounds)
        garment_image = make_garment_opaque(garment_image)
        try:
            _, segmentation_mask = estimate_body_fit(person, garment_image)
        except RuntimeError:
            app.logger.exception("Person segmentation failed; rendering without silhouette clipping.")
            segmentation_mask = None

        fit_fields = ("fit_x", "fit_y", "fit_width", "fit_height")
        fit_values = [request.form.get(field, "").strip() for field in fit_fields]
        supplied_fit = [bool(value) for value in fit_values]
        if any(supplied_fit):
            if not all(supplied_fit):
                raise ValueError("Fit preview data is incomplete. Reload the page and adjust the garment again.")
            try:
                x, y, w, h = (int(value) for value in fit_values)
            except ValueError as exc:
                raise ValueError("Fit preview data is invalid. Reload the page and adjust the garment again.") from exc
            expected_height = max(1, int(round(w * garment_image.height / garment_image.width)))
            if abs(h - expected_height) > 1:
                raise ValueError("Garment size is invalid. Adjust it in the preview and try again.")
            if x < 0 or y < 0 or w < 1 or h < 1 or x + w > person.width or y >= person.height:
                raise ValueError("Move the garment inside the photo before generating the result.")
        else:
            # The LLVM-compiled C++ OOP engine calculates the default torso placement.
            if ensure_engine():
                run = subprocess.run(
                    [ENGINE, str(person.width), str(person.height), str(garment_image.width), str(garment_image.height)],
                    check=True, capture_output=True, text=True
                )
                values = [int(x) for x in run.stdout.strip().split()]
                x, y, w, h = values
            else:
                x, y, w, h = calculate_torso_box(
                    person.width, person.height, garment_image.width, garment_image.height
                )
        garment_image = garment_image.resize((w, h), Image.Resampling.LANCZOS)
        garment_image = fit_garment_shape(garment_image)
        garment_image = clip_garment_to_person(garment_image, segmentation_mask, x, y)
        visible_height = min(h, person.height - y)
        person.alpha_composite(garment_image.crop((0, 0, w, visible_height)), (x, y))

        result_name = f"result_{uuid.uuid4().hex}.png"
        person.convert("RGB").save(os.path.join(OUTPUT_DIR, result_name), quality=95)
        metadata_path = fit_metadata_path(result_name)
        with open(metadata_path, "w", encoding="utf-8") as metadata_file:
            json.dump(
                {
                    "photo_name": photo_name,
                    "garment_id": garment["id"],
                    "fit": {"x": x, "y": y, "width": w, "height": h},
                },
                metadata_file,
            )
        return render_template(
            "result.html", result=result_name, garment=garment["name"], adjustable=True
        )
    except Exception as exc:
        flash(f"Try-on could not be completed: {exc}")
        return redirect(url_for("index"))


@app.route("/adjust/<result_name>")
def adjust_fit(result_name):
    metadata = load_fit_metadata(result_name)
    if metadata is None:
        flash("This result cannot be adjusted. Please upload the photo again.")
        return redirect(url_for("index"))
    garment = next(g for g in GARMENTS if g["id"] == metadata["garment_id"])
    return render_template(
        "index.html",
        garments=GARMENTS,
        edit_result=result_name,
        edit_garment=garment["id"],
        edit_fit=metadata["fit"],
        source_photo_url=url_for("fit_photo", result_name=result_name),
    )


@app.route("/fit-photo/<result_name>")
def fit_photo(result_name):
    metadata = load_fit_metadata(result_name)
    if metadata is None:
        return "Photo not found.", 404
    return send_from_directory(UPLOAD_DIR, metadata["photo_name"])


@app.route("/outputs/<path:filename>")
def output_file(filename):
    return send_from_directory(OUTPUT_DIR, filename)

if __name__ == "__main__":
    print("Virtual Try-On is running at http://127.0.0.1:5000")
    app.run(debug=True)
