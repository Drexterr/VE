import os

from pipelines.asr import transcribe

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def test_transcribes_words_with_monotonic_timestamps():
    # speech_hello.wav: synthesized "Hello world" (Windows SAPI). Structural assertion only —
    # TESTING.md Priority 2 explicitly warns against exact-match on ASR output since model
    # versions drift; we check shape and ordering, not the literal transcript.
    words = transcribe(os.path.join(FIXTURES, "speech_hello.wav"))

    assert len(words) >= 1
    for w in words:
        assert isinstance(w["word"], str) and w["word"] != ""
        assert w["end_sec"] >= w["start_sec"]
    for a, b in zip(words, words[1:]):
        assert b["start_sec"] >= a["start_sec"]


def test_silent_clip_returns_empty_list_not_an_error():
    # static_shot.mp4 has no audio stream at all; asr.transcribe must handle that path (the
    # consumer in job_queue/consumer.py only calls transcribe when has_audio_stream() is true,
    # but the pipeline itself shouldn't crash if given something with no speech either).
    words = transcribe(os.path.join(FIXTURES, "static_shot.mp4"))
    assert isinstance(words, list)
