"""Face/object detection + basic tracking (FR-13) — gives the agent a real subject position to
zoom toward instead of a guessed center-frame crop.

Uses mediapipe's Tasks API (BlazeFace short-range model) for per-frame detection, sampled every
SAMPLE_INTERVAL_SEC rather than every frame (video-length-proportional cost, per SRD §6b's
framing of understanding-layer cost), plus a simple greedy IOU tracker to link detections across
sampled frames into stable track_ids.
"""

import os
import urllib.request
from typing import TypedDict

import cv2
import mediapipe as mp
from mediapipe.tasks.python import vision
from mediapipe.tasks.python.core import base_options as base_options_module

# Small (~230KB), not checked into git (see .gitignore) — downloaded once on first use and
# cached, the same "don't block the skeleton on a model download" reasoning as requirements.txt's
# note on faster-whisper/PySceneDetect.
_MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite"
_MODEL_PATH = os.path.join(os.path.dirname(__file__), "..", "models", "blaze_face_short_range.tflite")

SAMPLE_INTERVAL_SEC = 0.5
IOU_MATCH_THRESHOLD = 0.3


class Frame(TypedDict):
    time_sec: float
    bbox: list[float]  # [x, y, w, h], normalized 0-1


class FaceTrack(TypedDict):
    track_id: str
    frames: list[Frame]


def _ensure_model() -> str:
    if not os.path.exists(_MODEL_PATH):
        os.makedirs(os.path.dirname(_MODEL_PATH), exist_ok=True)
        urllib.request.urlretrieve(_MODEL_URL, _MODEL_PATH)
    return _MODEL_PATH


def _iou(a: list[float], b: list[float]) -> float:
    ax0, ay0, aw, ah = a
    bx0, by0, bw, bh = b
    ix0, iy0 = max(ax0, bx0), max(ay0, by0)
    ix1, iy1 = min(ax0 + aw, bx0 + bw), min(ay0 + ah, by0 + bh)
    iw, ih = max(0.0, ix1 - ix0), max(0.0, iy1 - iy0)
    intersection = iw * ih
    union = aw * ah + bw * bh - intersection
    return intersection / union if union > 0 else 0.0


def detect_faces(video_path: str) -> list[FaceTrack]:
    options = vision.FaceDetectorOptions(
        base_options=base_options_module.BaseOptions(model_asset_path=_ensure_model()),
        running_mode=vision.RunningMode.VIDEO,
    )

    cap = cv2.VideoCapture(video_path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    frame_interval = max(1, round(fps * SAMPLE_INTERVAL_SEC))

    active_tracks: dict[str, list[float]] = {}  # track_id -> most recent bbox
    tracks: dict[str, FaceTrack] = {}
    next_track_num = 0

    try:
        with vision.FaceDetector.create_from_options(options) as detector:
            frame_index = 0
            while True:
                ok, frame = cap.read()
                if not ok:
                    break
                if frame_index % frame_interval == 0:
                    time_sec = frame_index / fps
                    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                    mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                    result = detector.detect_for_video(mp_image, int(time_sec * 1000))

                    height, width = frame.shape[:2]
                    matched_this_frame: set[str] = set()

                    for detection in result.detections:
                        box = detection.bounding_box
                        normalized = [box.origin_x / width, box.origin_y / height, box.width / width, box.height / height]

                        best_id, best_score = None, 0.0
                        for track_id, last_bbox in active_tracks.items():
                            if track_id in matched_this_frame:
                                continue
                            score = _iou(normalized, last_bbox)
                            if score > best_score:
                                best_id, best_score = track_id, score

                        if best_id is not None and best_score >= IOU_MATCH_THRESHOLD:
                            track_id = best_id
                        else:
                            track_id = f"face-{next_track_num}"
                            next_track_num += 1
                            tracks[track_id] = {"track_id": track_id, "frames": []}

                        active_tracks[track_id] = normalized
                        matched_this_frame.add(track_id)
                        tracks[track_id]["frames"].append({"time_sec": time_sec, "bbox": normalized})

                    # A track not seen this sampled frame stops being eligible to re-match later
                    # detections against its stale position — prevents a face that left frame
                    # from silently "catching" an unrelated face that enters much later.
                    active_tracks = {tid: bbox for tid, bbox in active_tracks.items() if tid in matched_this_frame}

                frame_index += 1
    finally:
        cap.release()

    return list(tracks.values())
