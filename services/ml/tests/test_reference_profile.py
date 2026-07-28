import os

from ffprobe import has_audio_stream, probe_duration_sec
from pipelines.reference_profile import build_structural_profile

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def test_builds_a_structural_profile_with_one_cut_near_the_known_boundary():
    # two_shot_cut.mp4: red 0-2s, hard-cuts to blue 2-4s (see test_scenes.py for regen instructions).
    path = os.path.join(FIXTURES, "two_shot_cut.mp4")
    duration = probe_duration_sec(path)
    profile = build_structural_profile(path, duration, has_audio_stream(path))

    assert profile["duration_sec"] == duration
    assert len(profile["cut_timing_offsets_sec"]) == 1
    assert abs(profile["cut_timing_offsets_sec"][0] - 2.0) < 0.3
    assert profile["transitions"] == [{"at_sec": profile["cut_timing_offsets_sec"][0], "type": "cut"}]
    assert profile["beat_grid"] is None  # fixture has no audio track
    assert profile["text_overlay_timing_pattern"] is None  # not implemented — see module docstring


def test_pacing_curve_covers_the_full_duration_in_contiguous_windows():
    path = os.path.join(FIXTURES, "two_shot_cut.mp4")
    duration = probe_duration_sec(path)
    profile = build_structural_profile(path, duration, has_audio_stream(path))

    windows = profile["pacing_curve"]
    assert windows[0]["window_start_sec"] == 0.0
    assert windows[-1]["window_end_sec"] == duration
    for i in range(len(windows) - 1):
        assert windows[i]["window_end_sec"] == windows[i + 1]["window_start_sec"]  # no gaps/overlaps
    assert all(w["avg_shot_length_sec"] > 0 for w in windows)


def test_static_single_shot_has_no_cuts_and_one_wide_pacing_window():
    path = os.path.join(FIXTURES, "static_shot.mp4")
    duration = probe_duration_sec(path)
    profile = build_structural_profile(path, duration, has_audio_stream(path))

    assert profile["cut_timing_offsets_sec"] == []
    assert profile["transitions"] == []
    # a single continuous shot -> every pacing window's "avg shot length" equals the window's own span
    for w in profile["pacing_curve"]:
        assert abs(w["avg_shot_length_sec"] - (w["window_end_sec"] - w["window_start_sec"])) < 1e-9
