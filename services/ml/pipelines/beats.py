"""Audio beat/tempo detection (FR-2), used by sync_cuts_to_beat.

STUB: real implementation should use librosa (see requirements.txt note).
"""

from typing import TypedDict


class BeatGrid(TypedDict):
    beat_times_sec: list[float]
    tempo_bpm: float


def detect_beats(audio_path: str, has_audio: bool) -> BeatGrid | None:
    # TODO(Phase 0): replace with librosa.beat.beat_track.
    if not has_audio:
        return None
    return {"beat_times_sec": [], "tempo_bpm": 0.0}
