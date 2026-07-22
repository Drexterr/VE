"""Shot/scene boundary detection (FR-2).

STUB: real implementation should use PySceneDetect (see requirements.txt note).
"""

from typing import TypedDict


class Scene(TypedDict):
    start_sec: float
    end_sec: float


def detect_scenes(video_path: str, duration_sec: float) -> list[Scene]:
    # TODO(Phase 0): replace with PySceneDetect content-aware detection.
    # Placeholder: treat the whole clip as one scene so downstream code has a valid,
    # non-empty structure to work against before the real detector is wired in.
    return [{"start_sec": 0.0, "end_sec": duration_sec}]
