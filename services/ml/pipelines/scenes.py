"""Shot/scene boundary detection (FR-2)."""

from typing import TypedDict

from scenedetect import SceneManager, open_video
from scenedetect.detectors import ContentDetector


class Scene(TypedDict):
    start_sec: float
    end_sec: float


def detect_scenes(video_path: str, duration_sec: float) -> list[Scene]:
    video = open_video(video_path)
    scene_manager = SceneManager()
    scene_manager.add_detector(ContentDetector())
    scene_manager.detect_scenes(video)
    detected = scene_manager.get_scene_list()

    if not detected:
        # No cuts found (or a single static shot) — treat the whole clip as one scene rather
        # than returning an empty, unusable list.
        return [{"start_sec": 0.0, "end_sec": duration_sec}]

    return [{"start_sec": start.seconds, "end_sec": end.seconds} for start, end in detected]
