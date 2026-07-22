"""Rough visual tagging: talking head / action / b-roll / static (FR-2).

STUB: real implementation likely a lightweight CLIP-based classifier or heuristic over sampled
frames.
"""

from typing import TypedDict


class TagSegment(TypedDict):
    start_sec: float
    end_sec: float
    tag: str  # "talking_head" | "action" | "b_roll" | "static"


def tag_segments(video_path: str, duration_sec: float) -> list[TagSegment]:
    # TODO(Phase 0): replace with a real classifier over sampled frames.
    return [{"start_sec": 0.0, "end_sec": duration_sec, "tag": "b_roll"}]
