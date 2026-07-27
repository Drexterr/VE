"""Audio beat/tempo detection (FR-2), used by sync_cuts_to_beat."""

from typing import TypedDict

import librosa
import numpy as np


class BeatGrid(TypedDict):
    beat_times_sec: list[float]
    tempo_bpm: float


def detect_beats(audio_path: str, has_audio: bool) -> BeatGrid | None:
    if not has_audio:
        return None

    y, sr = librosa.load(audio_path, sr=None, mono=True)
    tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr)
    beat_times = librosa.frames_to_time(beat_frames, sr=sr)

    # librosa's beat_track returns tempo as a 1-element numpy array, not a scalar. Naively
    # checking hasattr(tempo, "__float__") is not a valid guard — numpy arrays define
    # __float__ structurally regardless of shape, and calling it on anything but a true 0-d/
    # single-element array raises "only 0-dimensional arrays can be converted to Python
    # scalars" (confirmed live). Flattening first is the only shape-agnostic way to get a
    # plain float that serializes cleanly as JSON (see ADR-012's jsonb lesson generally: don't
    # assume a numeric type from a library round-trips the way you expect).
    tempo_bpm = float(np.asarray(tempo).reshape(-1)[0])

    return {"beat_times_sec": [float(t) for t in beat_times], "tempo_bpm": tempo_bpm}
