"""Speech-to-text with word-level timestamps (FR-2, SRD §5 ingestion layer)."""

import os
from typing import TypedDict

from faster_whisper import WhisperModel


class Word(TypedDict):
    word: str
    start_sec: float
    end_sec: float


# "tiny"/"base" trade accuracy for speed and a small model download (~75-150MB) — a reasonable
# Phase 0 default. CPU int8 keeps this usable without a GPU; revisit sizing once real footage
# volume tells us whether latency (NFR-1) or accuracy is the binding constraint.
_MODEL_SIZE = os.environ.get("ASR_MODEL_SIZE", "base")
_model: WhisperModel | None = None


def _get_model() -> WhisperModel:
    global _model
    if _model is None:
        _model = WhisperModel(_MODEL_SIZE, device="cpu", compute_type="int8")
    return _model


def transcribe(audio_path: str) -> list[Word]:
    try:
        segments, _info = _get_model().transcribe(audio_path, word_timestamps=True)
    except IndexError:
        # faster-whisper's PyAV decoder raises a bare IndexError (not a documented exception)
        # when the input has no audio stream to decode at all. In the real ingest pipeline
        # (job_queue/consumer.py) this path is guarded by has_audio_stream() first, but
        # transcribe() shouldn't surface an opaque crash if called directly on video-only media.
        return []

    words: list[Word] = []
    for segment in segments:
        for w in segment.words or []:
            words.append({"word": w.word.strip(), "start_sec": w.start, "end_sec": w.end})
    return words
