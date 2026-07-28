"""Phase 3 structural-profile extraction (ADR-002): reuses the same shot/beat understanding
pipelines Phase 0/1 already built (scenes.py, beats.py) against a *reference* video, and reduces
their output to an abstracted structural pattern — offsets and curves, never frames or audio.

Scope note (see DECISIONS.md ADR-002's Phase 3 addendum): transition *type* is reported as "cut"
for every detected boundary, since PySceneDetect's content-threshold detector finds hard cuts, not
crossfades/wipes, and a real transition-type classifier is a separate capability this pass didn't
build. Text-overlay timing pattern is not implemented at all — it needs OCR/text-region detection,
which nothing in this sidecar currently does, and a heuristic stand-in would produce
plausible-looking but unvalidated data.
"""

from typing import TypedDict

from pipelines.beats import BeatGrid, detect_beats
from pipelines.scenes import Scene, detect_scenes


class PacingWindow(TypedDict):
    window_start_sec: float
    window_end_sec: float
    avg_shot_length_sec: float


class Transition(TypedDict):
    at_sec: float
    type: str


class StructuralProfile(TypedDict):
    duration_sec: float
    cut_timing_offsets_sec: list[float]
    pacing_curve: list[PacingWindow]
    transitions: list[Transition]
    beat_grid: BeatGrid | None
    text_overlay_timing_pattern: None  # not implemented — see module docstring


PACING_WINDOW_SEC = 3.0


def _cut_offsets(scenes: list[Scene]) -> list[float]:
    # A boundary is where one scene ends and the next begins — the first scene's start (0.0)
    # isn't a "cut," it's the start of the clip.
    return [s["start_sec"] for s in scenes[1:]]


def _pacing_curve(scenes: list[Scene], duration_sec: float) -> list[PacingWindow]:
    if duration_sec <= 0:
        return []
    windows: list[PacingWindow] = []
    window_start = 0.0
    while window_start < duration_sec:
        window_end = min(window_start + PACING_WINDOW_SEC, duration_sec)
        shots_in_window = [s for s in scenes if s["start_sec"] < window_end and s["end_sec"] > window_start]
        avg_shot_length = (window_end - window_start) / max(len(shots_in_window), 1)
        windows.append({"window_start_sec": window_start, "window_end_sec": window_end, "avg_shot_length_sec": avg_shot_length})
        window_start = window_end
    return windows


def build_structural_profile(video_path: str, duration_sec: float, has_audio: bool) -> StructuralProfile:
    scenes = detect_scenes(video_path, duration_sec)
    beats = detect_beats(video_path, has_audio)

    return {
        "duration_sec": duration_sec,
        "cut_timing_offsets_sec": _cut_offsets(scenes),
        "pacing_curve": _pacing_curve(scenes, duration_sec),
        "transitions": [{"at_sec": offset, "type": "cut"} for offset in _cut_offsets(scenes)],
        "beat_grid": beats,
        "text_overlay_timing_pattern": None,
    }
