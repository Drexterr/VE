import os

from pipelines.beats import detect_beats

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def test_detects_tempo_and_beats_close_to_known_120bpm_fixture():
    # beat_120bpm.wav: a synthetic click every 0.5s (120 BPM), 4s long, 8 clicks (see
    # tests/fixtures — regenerate via
    # `ffmpeg -f lavfi -i "aevalsrc=exprs='sin(2*PI*1000*t)*if(lt(mod(t,0.5),0.05),1,0)':s=22050:d=4"
    # -c:a pcm_s16le beat_120bpm.wav` if this fixture ever needs to change).
    # Structural/tolerance assertion only (TESTING.md Priority 2) — librosa's beat tracker is an
    # estimator, not an exact clock; it won't reproduce 120.000 BPM off a pure sine click.
    result = detect_beats(os.path.join(FIXTURES, "beat_120bpm.wav"), has_audio=True)

    assert result is not None
    assert 90 <= result["tempo_bpm"] <= 150
    assert len(result["beat_times_sec"]) >= 5  # roughly 8 clicks expected, allow some slack

    gaps = [b - a for a, b in zip(result["beat_times_sec"], result["beat_times_sec"][1:])]
    assert all(0.3 <= gap <= 0.7 for gap in gaps)  # ~0.5s apart, not wildly off


def test_no_audio_returns_none_not_an_error():
    result = detect_beats(os.path.join(FIXTURES, "static_shot.mp4"), has_audio=False)
    assert result is None
