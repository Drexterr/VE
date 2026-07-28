"""AI background removal matting (FR-15 / ADR-009) — a distinct, GPU/CPU-cost-heavier pipeline
from apply_chroma_key's cheap ffmpeg colorkey filter (apps/api/src/services/render/chroma-key.ts).
Uses mediapipe's Tasks API with the pretrained "selfie segmenter" model (same category of small,
CPU-capable pretrained model as faces.py's BlazeFace — not a from-scratch model, per SRD §6b's
framing of understanding-layer cost) to produce a per-frame foreground/background mask, encoded
as the alpha channel of a VP9 .webm so the render compiler can composite it over any background.

Segmenting every frame (unlike faces.py's 0.5s sampling) because a coarse-then-tracked mask would
visibly "step" between segmentation updates on a moving subject — matting needs per-frame alpha,
not an interpolated position.
"""

import os
import subprocess
import tempfile
import urllib.request

import cv2
import mediapipe as mp
from mediapipe.tasks.python import vision
from mediapipe.tasks.python.core import base_options as base_options_module

_MODEL_URL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite"
_MODEL_PATH = os.path.join(os.path.dirname(__file__), "..", "models", "selfie_segmenter.tflite")


def _ensure_model() -> str:
    if not os.path.exists(_MODEL_PATH):
        os.makedirs(os.path.dirname(_MODEL_PATH), exist_ok=True)
        urllib.request.urlretrieve(_MODEL_URL, _MODEL_PATH)
    return _MODEL_PATH


class MatteError(Exception):
    pass


def matte_video(input_path: str, output_path: str, in_point_sec: float, out_point_sec: float) -> None:
    """Writes a VP9+alpha .webm to output_path covering [in_point_sec, out_point_sec) of
    input_path: RGB unchanged, alpha = mediapipe's per-frame foreground mask (already 0/255,
    confirmed live against ImageSegmenter's category_mask output)."""
    options = vision.ImageSegmenterOptions(
        base_options=base_options_module.BaseOptions(model_asset_path=_ensure_model()),
        running_mode=vision.RunningMode.VIDEO,
        output_category_mask=True,
    )

    cap = cv2.VideoCapture(input_path)
    if not cap.isOpened():
        raise MatteError(f"could not open video: {input_path}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    start_frame = int(in_point_sec * fps)
    end_frame = int(out_point_sec * fps)
    cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

    with tempfile.TemporaryDirectory() as frame_dir:
        out_index = 0
        try:
            with vision.ImageSegmenter.create_from_options(options) as segmenter:
                frame_index = start_frame
                while frame_index < end_frame:
                    ok, frame = cap.read()
                    if not ok:
                        break
                    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                    mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                    result = segmenter.segment_for_video(mp_image, int((frame_index / fps) * 1000))
                    mask = result.category_mask.numpy_view()[:, :, 0]  # (H, W, 1) -> (H, W), values already 0/255

                    # Confirmed live (this session, via an actual rendered composite): for the
                    # selfie_segmenter model, category_mask's 255 marks BACKGROUND and 0 marks
                    # the person — opposite of the "255 = keep" assumption that would match most
                    # other mask conventions. A first version without this inversion visibly
                    # composited the *background* on top and cut a person-shaped hole out of it.
                    rgba = cv2.cvtColor(frame, cv2.COLOR_BGR2BGRA)
                    rgba[:, :, 3] = 255 - mask
                    cv2.imwrite(os.path.join(frame_dir, f"f{out_index:06d}.png"), rgba)
                    out_index += 1
                    frame_index += 1
        finally:
            cap.release()

        if out_index == 0:
            raise MatteError(f"no frames in range [{in_point_sec}, {out_point_sec}) — nothing to matte")

        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-framerate",
                str(fps),
                "-i",
                os.path.join(frame_dir, "f%06d.png"),
                "-c:v",
                "libvpx-vp9",
                "-pix_fmt",
                "yuva420p",
                "-auto-alt-ref",
                "0",
                output_path,
            ],
            check=True,
            capture_output=True,
        )
