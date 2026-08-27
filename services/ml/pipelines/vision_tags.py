"""Visual tagging: talking_head / action / b_roll / static (FR-2), per detected scene.

Was a stub — every clip labeled "b_roll" for its full duration regardless of content, which
weakened the agent's editing choices (buildUserPrompt, apps/api's prompts.ts, never even read
the field). This is a real heuristic classifier, not a placeholder: face presence (reused from
faces.py's already-computed detections — no second face-detection pass over the video) plus a
lightweight motion score (mean grayscale frame-difference between sampled frames, downscaled for
speed) drive a real per-scene tag, on the same 4-category vocabulary the schema already commits
to (media_analysis.tags' TypedDict, TESTING.md's TestVisionTags_TalkingHeadVsAction).

Deliberately a heuristic over sampled frames, not a CLIP/ML classifier (the stub's own docstring
named both as options) — this codebase's existing pipelines already lean toward "a real, working
heuristic beats an unshipped ideal" where the gap is real (e.g. compile.ts's speed-ramp average-
factor approximation, ADR-016's GPU-utilization deferral) rather than adding a new heavyweight
model dependency (CLIP + its weights) for a signal a cheap motion+face heuristic already
captures reasonably well.
"""

import cv2
import numpy as np
from typing import TypedDict


class TagSegment(TypedDict):
    start_sec: float
    end_sec: float
    tag: str  # "talking_head" | "action" | "b_roll" | "static"


class Scene(TypedDict):
    start_sec: float
    end_sec: float


class FaceFrame(TypedDict):
    time_sec: float
    bbox: list[float]


class FaceTrack(TypedDict):
    track_id: str
    frames: list[FaceFrame]


# Downscaled grayscale frame size for the motion metric — speed over precision; a per-scene
# "how much changed" bucket doesn't need full resolution.
_MOTION_SAMPLE_SIZE = (64, 64)
# Sample at most this many frames within a scene to score its motion — a 30s static shot and a
# 2s cut should cost roughly the same to classify, not scale with scene length.
_MAX_MOTION_SAMPLES = 8
_MOTION_SAMPLE_INTERVAL_SEC = 0.5

# Calibrated against real measured values on tests/fixtures (see test_vision_tags.py's own
# calibration comment for the exact numbers) — a solid-color/looped-photo static fixture
# measures ~0.00000, a slow color-gradient drift ("b_roll"-like) fixture ~0.0027, and a
# continuously-zooming mandelbrot ("action"-like) fixture ~0.0185. These are deliberately wide
# bands, not precise physical units — a heuristic bucketing real footage into "did basically
# nothing happen" vs "some change" vs "constant change," same structural-not-exact-match spirit
# as this pipeline directory's other detectors (scenes.py, beats.py).
_STATIC_MOTION_THRESHOLD = 0.001
_ACTION_MOTION_THRESHOLD = 0.01

# A face has to cover a meaningful fraction of the frame, and be present for a good share of the
# scene's sampled timestamps, to count as "this scene is about a person talking to camera" —
# not just any incidental face in a wide b-roll shot.
_FACE_AREA_THRESHOLD = 0.02
_FACE_PRESENCE_FRACTION_THRESHOLD = 0.5


def _mean_frame_diff(video_path: str, start_sec: float, end_sec: float) -> float:
    """Average grayscale pixel difference (0..1) between consecutive sampled frames within
    [start_sec, end_sec) — a cheap, dependency-free stand-in for optical flow. Not motion
    *direction*, just "how much changed."""
    cap = cv2.VideoCapture(video_path)
    try:
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        duration = max(0.01, end_sec - start_sec)
        sample_count = min(_MAX_MOTION_SAMPLES, max(2, int(duration / _MOTION_SAMPLE_INTERVAL_SEC) + 1))
        sample_times = np.linspace(start_sec, end_sec, sample_count, endpoint=False)

        prev_frame = None
        diffs: list[float] = []
        for t in sample_times:
            cap.set(cv2.CAP_PROP_POS_FRAMES, round(t * fps))
            ok, frame = cap.read()
            if not ok:
                continue
            small = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), _MOTION_SAMPLE_SIZE)
            if prev_frame is not None:
                diffs.append(float(np.abs(small.astype(np.int16) - prev_frame.astype(np.int16)).mean()) / 255.0)
            prev_frame = small

        return sum(diffs) / len(diffs) if diffs else 0.0
    finally:
        cap.release()


def _face_dominance(face_tracks: list[FaceTrack], start_sec: float, end_sec: float) -> bool:
    """Whether a reasonably large face is present for most of this scene's timeline — reuses
    faces.py's already-computed detections (SAMPLE_INTERVAL_SEC=0.5 there) rather than running a
    second detection pass."""
    duration = max(0.01, end_sec - start_sec)
    expected_samples = max(1, round(duration / 0.5))

    frames_in_window = [
        frame
        for track in face_tracks
        for frame in track["frames"]
        if start_sec <= frame["time_sec"] < end_sec
    ]
    large_frames = [f for f in frames_in_window if f["bbox"][2] * f["bbox"][3] >= _FACE_AREA_THRESHOLD]
    return len(large_frames) / expected_samples >= _FACE_PRESENCE_FRACTION_THRESHOLD


def _classify_scene(video_path: str, scene: Scene, face_tracks: list[FaceTrack]) -> str:
    if _face_dominance(face_tracks, scene["start_sec"], scene["end_sec"]):
        return "talking_head"

    motion = _mean_frame_diff(video_path, scene["start_sec"], scene["end_sec"])
    if motion >= _ACTION_MOTION_THRESHOLD:
        return "action"
    if motion <= _STATIC_MOTION_THRESHOLD:
        return "static"
    return "b_roll"


def tag_segments(video_path: str, scenes: list[Scene], face_tracks: list[FaceTrack] | None = None) -> list[TagSegment]:
    if not scenes:
        return []
    tracks = face_tracks or []
    return [
        {"start_sec": scene["start_sec"], "end_sec": scene["end_sec"], "tag": _classify_scene(video_path, scene, tracks)}
        for scene in scenes
    ]
