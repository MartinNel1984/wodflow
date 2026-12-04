"""Wodflow face API (runs on CT 118, the Optimus GPU container).

Deployed to /opt/gpu-api/face_api.py, venv /opt/face, systemd unit gpu-face (port 8004).
Source lives in the Wodflow repo for the record; the copy on CT 118 is what runs.

One endpoint, POST /v1/face/detect: image in, faces out (box, detection score, 512-d ArcFace
embedding). Nothing is written to disk and nothing is logged about the image. Used for
  - indexing event photos (scripts/build-face-index.mjs), and
  - the athlete's "Find my photos" selfie search (app/api/photos/find).
The selfie bytes live only in memory for the length of the request.

Same rules as the other GPU services: IP allow-list, per-project bearer key (service name
"face"), one GPU job at a time via gpu_slot, and the model is dropped from VRAM after 30 s idle
so the chat model / SDXL keep their room.
"""
import gc
import sys
import threading
import time

sys.path.insert(0, "/opt/gpu-api")

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile

from common import auth, gpu_slot, install_ip_allowlist

IDLE_SECONDS = 30
MAX_BYTES = 20 * 1024 * 1024
MAX_SIDE = 2400  # decode then shrink anything bigger; detection letterboxes to 1280 anyway

app = FastAPI(title="Wodflow face API")
install_ip_allowlist(app)

_lock = threading.Lock()
_models = {}  # "photo" (1280 canvas, crowd shots) and "selfie" (640 canvas, face fills the frame)
_last = 0.0


def _get(kind="photo"):
    # Two separately prepared detectors: with a single one prepared at 1280, selfie-sized faces were not
    # found at any canvas size (insightface quirk, seen 12-04), and prepared at 640 the crowd-shot recall drops.
    global _last
    with _lock:
        if kind not in _models:
            from insightface.app import FaceAnalysis

            fa = FaceAnalysis(
                name="buffalo_l",
                root="/opt/face",
                allowed_modules=["detection", "recognition"],
                providers=["CUDAExecutionProvider"],
            )
            size = 640 if kind == "selfie" else 1280
            fa.prepare(ctx_id=0, det_size=(size, size), det_thresh=0.4)
            _models[kind] = fa
        _last = time.time()
        return _models[kind]


def _reaper():
    while True:
        time.sleep(5)
        with _lock:
            if _models and time.time() - _last > IDLE_SECONDS:
                _models.clear()
                gc.collect()


threading.Thread(target=_reaper, daemon=True).start()


@app.get("/health")
def health():
    return {"ok": True, "loaded": sorted(_models)}


def _run(img, kind="photo"):
    global _last
    fa = _get(kind)
    faces = fa.get(img)
    if kind == "selfie" and not faces:
        fa.det_model.input_size = (320, 320)  # very close-up selfie: even smaller canvas
        faces = fa.get(img)
        fa.det_model.input_size = (640, 640)
    _last = time.time()
    out = []
    for f in faces:
        x1, y1, x2, y2 = [float(v) for v in f.bbox]
        out.append(
            {
                "bbox": [round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)],
                "score": round(float(f.det_score), 4),
                "embedding": [round(float(v), 5) for v in f.normed_embedding],
            }
        )
    return out


@app.post("/v1/face/detect")
async def detect(file: UploadFile = File(...), kind: str = Form("photo"), authorization: str = Header(None)):
    auth(authorization, "face")
    data = await file.read()
    if not data or len(data) > MAX_BYTES:
        raise HTTPException(413, "image missing or too large")
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(415, "not a readable image")
    h, w = img.shape[:2]
    scale = 1.0
    if max(h, w) > MAX_SIDE:
        scale = MAX_SIDE / max(h, w)
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    import asyncio

    async with gpu_slot("Face search"):
        faces = await asyncio.get_running_loop().run_in_executor(None, _run, img, "selfie" if kind == "selfie" else "photo")
    if scale != 1.0:
        for f in faces:
            f["bbox"] = [round(v / scale, 1) for v in f["bbox"]]
    return {"width": w, "height": h, "faces": faces}
