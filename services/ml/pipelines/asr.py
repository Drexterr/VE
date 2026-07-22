"""Speech-to-text with word-level timestamps (FR-2, SRD §5 ingestion layer).

STUB: real implementation should use faster-whisper (see requirements.txt note). The contract
below — a list of {word, start_sec, end_sec} — is what downstream code (auto-captions,
media_analysis.transcript) is written against, so get the shape right even before the model is
wired in.
"""

from typing import TypedDict


class Word(TypedDict):
    word: str
    start_sec: float
    end_sec: float


def transcribe(audio_path: str) -> list[Word]:
    # TODO(Phase 0): replace with faster-whisper. Keep the Word contract stable.
    return []
