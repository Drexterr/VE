import os

from ffprobe import probe_duration_sec
from pipelines.scenes import detect_scenes

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def test_finds_the_hard_cut_in_two_shot_cut_fixture():
    # two_shot_cut.mp4: red for 2s, hard-cuts to blue for 2s, 10fps (regenerate via
    # `ffmpeg -f lavfi -i color=c=red:s=160x120:d=2:r=10 -f lavfi -i color=c=blue:s=160x120:d=2:r=10
    # -filter_complex "[0:v][1:v]concat=n=2:v=1:a=0[v]" -map "[v]" -pix_fmt yuv420p two_shot_cut.mp4`
    # if this fixture ever needs to change — 10fps/2s-per-shot matters: a shorter/lower-fps
    # version was tried first and got merged into one scene by scenedetect's min_scene_len
    # filter, which is what test_scenes.py exists to catch).
    path = os.path.join(FIXTURES, "two_shot_cut.mp4")
    duration = probe_duration_sec(path)
    scenes = detect_scenes(path, duration)

    # Structural assertion, not exact-match (TESTING.md Priority 2 guidance — detector output
    # can drift slightly across scenedetect versions): expect the cut to land near t=2.0s.
    assert len(scenes) == 2
    assert scenes[0]["start_sec"] == 0.0
    assert abs(scenes[0]["end_sec"] - 2.0) < 0.3
    assert abs(scenes[1]["start_sec"] - scenes[0]["end_sec"]) < 1e-6
    assert abs(scenes[1]["end_sec"] - duration) < 0.3


def test_static_single_shot_has_no_false_positive_cuts():
    path = os.path.join(FIXTURES, "static_shot.mp4")
    duration = probe_duration_sec(path)
    scenes = detect_scenes(path, duration)

    assert len(scenes) == 1
    assert scenes[0]["start_sec"] == 0.0
    assert abs(scenes[0]["end_sec"] - duration) < 0.3
