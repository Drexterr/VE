"""Face/object detection + basic tracking (FR-13) — gives the agent a real subject position to
zoom toward instead of a guessed center-frame crop.

STUB: real implementation should use mediapipe or insightface for detection plus a simple IOU
tracker to link detections into tracks across frames.
"""

from typing import TypedDict


class Frame(TypedDict):
    time_sec: float
    bbox: list[float]  # [x, y, w, h], normalized 0-1


class FaceTrack(TypedDict):
    track_id: str
    frames: list[Frame]


def detect_faces(video_path: str) -> list[FaceTrack]:
    # TODO(Phase 1, per ROADMAP.md): replace with mediapipe/insightface + IOU tracker.
    return []
