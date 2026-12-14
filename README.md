# Virtual Try-On Technology using LLVM and OOP

A beginner-friendly college project prototype. The web interface is built with Flask, image composition uses Pillow, and an OOP C++ layout engine is compiled with LLVM/Clang (with g++ fallback).

## Requirements
- Python 3.9+
- MediaPipe pose detection (installed from `requirements.txt`; runs locally)
- LLVM/Clang (`clang++`) or `g++` to use the C++ layout engine (optional; Python fallback is used if neither is available)
- VS Code

## Run in VS Code

1. Extract this ZIP and open the `virtual_tryon_llvm_oop` folder in VS Code.
2. Open the VS Code terminal in this folder.
3. Create and activate a virtual environment:

   **Windows**
   ```powershell
   py -m venv .venv
   .venv\\Scripts\\activate
   ```

   **macOS/Linux**
   ```bash
   python3 -m venv .venv
   source .venv/bin/activate
   ```

4. Install dependencies:
   ```bash
   python -m pip install -r requirements.txt
   ```
5. To use the C++ layout engine, install LLVM/Clang and ensure `clang++` is on PATH. If Clang is unavailable, install a C++ compiler such as g++. Without a compiler, the app uses an equivalent Python layout calculation.
6. Start the application:
   ```bash
   python app.py
   ```
7. Open **http://127.0.0.1:5000** in your browser.

The fallback layout path attempts to compile `engine/main.cpp` into `engine/tryon_engine` (`engine/tryon_engine.exe` on Windows). If no compiler is available, the app uses the equivalent Python layout. You can also compile manually:

**Windows**
```powershell
clang++ -std=c++17 -O2 engine/main.cpp -o engine/tryon_engine.exe
```

**macOS/Linux**
```bash
clang++ -std=c++17 -O2 engine/main.cpp -o engine/tryon_engine
```

## How fitting, LLVM, and OOP are used
- `Clothing` encapsulates garment dimensions.
- MediaPipe estimates shoulder landmarks locally to position and size the garment for the uploaded photo. The preview size slider scales relative to that estimate, and results can be reopened for adjustment without uploading the photo again.
- The C++ `ImageProcessor` calculates a basic torso placement rectangle when preview coordinates are unavailable.
- `VirtualTryOn` coordinates that C++ fallback layout calculation.
- Clang/LLVM compiles and optimizes this C++ program.
- Python uses Pillow to crop, resize, and composite the transparent garment. The live preview updates immediately when an outfit is selected and lets users refine the estimated fit.

## Current prototype limitations
This is a working educational **overlay prototype**, not a production AI virtual fitting system. Pose landmarks size and place the 2D garment, while a person silhouette mask clips it to the visible outline. It does not perform garment/body-part segmentation, cloth deformation, or photorealistic rendering. For best results, use a front-facing image with the upper body visible. The catalog includes original formal and checked-shirt illustrations alongside the sample outfits.

## Suggested future enhancements
Improve garment segmentation, perspective/mesh warping, and the trained virtual try-on model; add authentication and a database. Uploaded photos and fit metadata are currently retained in the local `uploads` and `outputs` folders so a result can be adjusted. Keep user photo processing private and obtain consent before storing images.
