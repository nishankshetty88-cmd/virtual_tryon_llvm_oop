(() => {
  const form = document.querySelector(".panel");
  const photoInput = form.querySelector('input[name="photo"]');
  const canvas = document.getElementById("fitCanvas");
  const context = canvas.getContext("2d");
  const garmentCanvas = document.createElement("canvas");
  const garmentContext = garmentCanvas.getContext("2d");
  const editor = document.getElementById("fitEditor");
  const fitStatus = document.getElementById("fitStatus");
  const sizeSlider = document.getElementById("fitSize");
  const sizeValue = document.getElementById("fitSizeValue");
  const sourcePhotoUrl = form.dataset.sourcePhotoUrl;
  const editResult = form.dataset.editResult;
  let initialFit = form.dataset.initialFit ? JSON.parse(form.dataset.initialFit) : null;
  const fitInputs = {
    x: document.getElementById("fitX"),
    y: document.getElementById("fitY"),
    width: document.getElementById("fitWidth"),
    height: document.getElementById("fitHeight"),
  };
  let photoImage;
  let garmentImage;
  let garmentBounds;
  let overlay = { x: 0, y: 0, width: 0, height: 0 };
  let dragMode = null;
  let dragOffset = { x: 0, y: 0 };
  let estimateVersion = 0;
  let userAdjusted = false;
  let photoBlob;
  let bodyMaskImage;
  let baseFitWidth = 0;
  let savedFitApplied = false;
  let selectedGarmentInitialized = false;

  function getAlphaBounds(image) {
    const source = document.createElement("canvas");
    source.width = image.naturalWidth;
    source.height = image.naturalHeight;
    const sourceContext = source.getContext("2d", { willReadFrequently: true });
    sourceContext.drawImage(image, 0, 0);
    const imageData = sourceContext.getImageData(0, 0, source.width, source.height);
    const pixels = imageData.data;
    let left = source.width;
    let top = source.height;
    let right = -1;
    let bottom = -1;

    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        if (pixels[(y * source.width + x) * 4 + 3] > 0) {
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x);
          bottom = Math.max(bottom, y);
        }
      }
    }

    if (right < left || bottom < top) {
      throw new Error("The selected garment image has no visible pixels.");
    }
    for (let offset = 3; offset < pixels.length; offset += 4) {
      if (pixels[offset] >= 220) pixels[offset] = 255;
    }
    sourceContext.putImageData(imageData, 0, 0);
    return {
      canvas: source,
      bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 },
    };
  }

  function canvasPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * canvas.width / rect.width,
      y: (event.clientY - rect.top) * canvas.height / rect.height,
    };
  }

  function clampOverlay() {
    const aspect = garmentBounds.width / garmentBounds.height;
    overlay.width = Math.min(overlay.width, canvas.width);
    overlay.height = overlay.width / aspect;
    overlay.x = Math.max(0, Math.min(overlay.x, canvas.width - overlay.width));
    overlay.y = Math.max(0, Math.min(overlay.y, canvas.height - 1));
  }

  function resizeHandle() {
    const size = Math.max(14, canvas.width / 45);
    return {
      x: Math.min(overlay.x + overlay.width - size, canvas.width - size),
      y: Math.min(overlay.y + overlay.height - size, canvas.height - size),
      size,
    };
  }

  function updateFitFields() {
    fitInputs.x.value = Math.round(overlay.x);
    fitInputs.y.value = Math.round(overlay.y);
    fitInputs.width.value = Math.max(1, Math.round(overlay.width));
    fitInputs.height.value = Math.max(1, Math.round(overlay.height));
    const relativeSize = overlay.width * 100 / (baseFitWidth || overlay.width);
    sizeSlider.value = Math.max(Number(sizeSlider.min), Math.min(Number(sizeSlider.max), Math.round(relativeSize)));
    sizeValue.value = `${sizeSlider.value}%`;
    sizeValue.textContent = sizeValue.value;
  }

  function drawPreview() {
    if (!photoImage || !garmentImage || !garmentBounds) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(photoImage, 0, 0, canvas.width, canvas.height);
    garmentContext.clearRect(0, 0, canvas.width, canvas.height);
    const sourceLeft = garmentBounds.width * 0.30;
    const sourceRight = garmentBounds.width * 0.70;
    for (let top = 0; top < overlay.height; top += 12) {
      const stripHeight = Math.min(12, overlay.height - top);
      const progress = Math.max(0, Math.min(1, ((top + stripHeight / 2) / overlay.height - 0.15) / 0.6));
      const targetLeft = 0.30 - 0.15 * progress;
      const targetRight = 0.70 + 0.15 * progress;
      const sourceY = garmentBounds.y + top * garmentBounds.height / overlay.height;
      const sourceHeight = stripHeight * garmentBounds.height / overlay.height;
      garmentContext.drawImage(
        garmentImage,
        garmentBounds.x, sourceY, sourceLeft, sourceHeight,
        overlay.x, overlay.y + top, overlay.width * targetLeft, stripHeight
      );
      garmentContext.drawImage(
        garmentImage,
        garmentBounds.x + sourceLeft, sourceY, sourceRight - sourceLeft, sourceHeight,
        overlay.x + overlay.width * targetLeft, overlay.y + top,
        overlay.width * (targetRight - targetLeft), stripHeight
      );
      garmentContext.drawImage(
        garmentImage,
        garmentBounds.x + sourceRight, sourceY, garmentBounds.width - sourceRight, sourceHeight,
        overlay.x + overlay.width * targetRight, overlay.y + top,
        overlay.width * (1 - targetRight), stripHeight
      );
    }
    if (bodyMaskImage) {
      garmentContext.globalCompositeOperation = "destination-in";
      garmentContext.drawImage(bodyMaskImage, 0, 0, canvas.width, canvas.height);
      garmentContext.globalCompositeOperation = "source-over";
    }
    context.drawImage(garmentCanvas, 0, 0);
    context.save();
    context.strokeStyle = "#ffffff";
    context.lineWidth = Math.max(2, canvas.width / 450);
    context.setLineDash([8, 5]);
    context.strokeRect(overlay.x, overlay.y, overlay.width, overlay.height);
    context.setLineDash([]);
    const handle = resizeHandle();
    context.fillStyle = "#bd674d";
    context.fillRect(handle.x, handle.y, handle.size, handle.size);
    context.restore();
    updateFitFields();
  }

  function resizeFromSlider() {
    if (!photoImage || !garmentBounds) return;
    const centerX = overlay.x + overlay.width / 2;
    const centerY = overlay.y + overlay.height / 2;
    overlay.width = baseFitWidth * Number(sizeSlider.value) / 100;
    overlay.x = centerX - overlay.width / 2;
    overlay.y = centerY - overlay.width * garmentBounds.height / garmentBounds.width / 2;
    clampOverlay();
    drawPreview();
  }

  function adjustSizeBy(amount) {
    if (!photoImage || !garmentBounds) return;
    beginManualAdjustment();
    sizeSlider.value = Math.max(
      Number(sizeSlider.min),
      Math.min(Number(sizeSlider.max), Number(sizeSlider.value) + amount)
    );
    resizeFromSlider();
  }

  function beginManualAdjustment() {
    userAdjusted = true;
    estimateVersion += 1;
    fitStatus.textContent = "Manual adjustment active; drag or resize the garment as needed.";
  }

  async function estimateFit(preserveFit = false) {
    const selected = form.querySelector('input[name="garment"]:checked');
    const version = ++estimateVersion;
    userAdjusted = false;
    fitStatus.textContent = "Detecting shoulders on this device…";
    const data = new FormData();
    data.append("photo", photoInput.files[0] || photoBlob, "photo.png");
    data.append("garment", selected.value);

    try {
      const response = await fetch("/estimate-fit", { method: "POST", body: data });
      const result = await response.json();
      if (version !== estimateVersion || userAdjusted) return;
      if (!response.ok) throw new Error(result.error || "Pose estimation failed.");
      if (!result.fit) throw new Error("No fit estimate was returned.");
      if (result.detected && !preserveFit) {
        overlay = {
          x: result.fit.x,
          y: result.fit.y,
          width: result.fit.width,
          height: result.fit.height,
        };
        clampOverlay();
        fitStatus.textContent = result.person_mask
          ? "Shoulders detected; the garment follows your outline. Drag or resize to fine-tune."
          : "Shoulder landmarks detected. Drag or resize the garment to fine-tune the fit.";
      } else if (preserveFit) {
        fitStatus.textContent = result.person_mask
          ? "Previous fit restored and clipped to your outline. Adjust size or position as needed."
          : "Previous fit restored. Adjust size or position as needed.";
      } else {
        fitStatus.textContent = "Shoulders were not clear; adjust the starting fit manually.";
      }
      if (!preserveFit) {
        baseFitWidth = overlay.width;
        sizeSlider.value = 100;
      }
      if (result.person_mask) {
        const maskImage = new Image();
        maskImage.onload = () => {
          if (version !== estimateVersion || userAdjusted) return;
          bodyMaskImage = maskImage;
          drawPreview();
        };
        maskImage.onerror = () => {
          if (version !== estimateVersion) return;
          bodyMaskImage = null;
          fitStatus.textContent = "Person outline unavailable; using shoulder-based fit.";
          console.error("Could not load the locally generated person mask.");
          drawPreview();
        };
        maskImage.src = result.person_mask;
      } else {
        bodyMaskImage = null;
      }
      drawPreview();
    } catch (error) {
      if (version !== estimateVersion) return;
      fitStatus.textContent = `Automatic fit unavailable: ${error.message} Adjust the garment manually.`;
      console.error("Could not estimate garment fit:", error);
    }
  }

  function loadSelectedGarment() {
    const selected = form.querySelector('input[name="garment"]:checked');
    const image = selected.closest(".garment").querySelector("img");
    const setGarment = () => {
      const prepared = getAlphaBounds(image);
      garmentImage = prepared.canvas;
      garmentBounds = prepared.bounds;
      if (photoImage) {
        const restoringFit = initialFit && !savedFitApplied;
        if (restoringFit) {
          overlay = { ...initialFit };
          savedFitApplied = true;
          baseFitWidth = overlay.width;
          fitStatus.textContent = "Previous fit restored. Adjust size or position, then regenerate.";
        } else {
          overlay.height = overlay.width * garmentBounds.height / garmentBounds.width;
        }
        clampOverlay();
        editor.hidden = false;
        drawPreview();
        estimateFit(Boolean(restoringFit));
      }
      selectedGarmentInitialized = true;
    };

    if (image.complete && image.naturalWidth) {
      setGarment();
    } else {
      image.addEventListener("load", setGarment, { once: true });
    }
  }

  function loadPhoto(file) {
    photoBlob = file;
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      photoImage = image;
      const scale = Math.min(1, 1200 / image.naturalWidth, 1200 / image.naturalHeight);
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      garmentCanvas.width = canvas.width;
      garmentCanvas.height = canvas.height;
      if (garmentBounds) {
        const restoringFit = initialFit && !savedFitApplied;
        if (restoringFit) {
          overlay = { ...initialFit };
          savedFitApplied = true;
          baseFitWidth = overlay.width;
          fitStatus.textContent = "Previous fit restored. Adjust size or position, then regenerate.";
        } else {
          const upperBodyPhoto = canvas.width / canvas.height >= 0.8;
          overlay.width = canvas.width * (upperBodyPhoto ? 0.58 : 0.48);
          overlay.height = overlay.width * garmentBounds.height / garmentBounds.width;
          overlay.x = (canvas.width - overlay.width) / 2;
          overlay.y = canvas.height * (upperBodyPhoto ? 0.42 : 0.24);
        }
        clampOverlay();
        if (!baseFitWidth || !initialFit) baseFitWidth = overlay.width;
        editor.hidden = false;
        drawPreview();
        estimateFit(Boolean(restoringFit));
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      editor.hidden = true;
      fitStatus.textContent = "Could not read the selected photo. Try a JPG or PNG image.";
    };
    image.src = objectUrl;
  }

  photoInput.addEventListener("change", () => {
    estimateVersion += 1;
    userAdjusted = false;
    if (photoInput.files.length) {
      initialFit = null;
      savedFitApplied = false;
      baseFitWidth = 0;
      bodyMaskImage = null;
      loadPhoto(photoInput.files[0]);
    }
  });
  form.querySelectorAll('input[name="garment"]').forEach((input) => {
    input.addEventListener("change", () => {
      if (selectedGarmentInitialized) loadSelectedGarment();
    });
  });
  sizeSlider.addEventListener("input", () => {
    beginManualAdjustment();
    resizeFromSlider();
  });
  document.getElementById("fitSmaller").addEventListener("click", () => adjustSizeBy(-10));
  document.getElementById("fitLarger").addEventListener("click", () => adjustSizeBy(10));

  canvas.addEventListener("pointerdown", (event) => {
    if (!photoImage || !garmentBounds) return;
    beginManualAdjustment();
    const point = canvasPoint(event);
    const handle = resizeHandle();
    const onHandle = point.x >= handle.x && point.x <= handle.x + handle.size
      && point.y >= handle.y && point.y <= handle.y + handle.size;
    const insideOverlay = point.x >= overlay.x && point.x <= overlay.x + overlay.width
      && point.y >= overlay.y && point.y <= overlay.y + overlay.height;

    if (onHandle) {
      dragMode = "resize";
    } else {
      if (!insideOverlay) {
        overlay.x = point.x - overlay.width / 2;
        overlay.y = point.y - overlay.height / 2;
        clampOverlay();
      }
      dragMode = "move";
      dragOffset = { x: point.x - overlay.x, y: point.y - overlay.y };
    }
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
    drawPreview();
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!dragMode) return;
    const point = canvasPoint(event);
    if (dragMode === "move") {
      overlay.x = point.x - dragOffset.x;
      overlay.y = point.y - dragOffset.y;
    } else {
      const aspect = garmentBounds.width / garmentBounds.height;
      overlay.width = Math.max(point.x - overlay.x, (point.y - overlay.y) * aspect);
    }
    clampOverlay();
    drawPreview();
  });

  canvas.addEventListener("pointerup", () => {
    dragMode = null;
  });
  canvas.addEventListener("pointercancel", () => {
    dragMode = null;
  });
  loadSelectedGarment();
  if (sourcePhotoUrl) {
    fetch(sourcePhotoUrl)
      .then((response) => {
        if (!response.ok) throw new Error("Could not reload the photo for adjustment.");
        return response.blob();
      })
      .then((blob) => loadPhoto(blob))
      .catch((error) => {
        fitStatus.textContent = error.message;
        editor.hidden = false;
      });
  }
})();
