import os

from pipelines.faces import detect_faces
from pipelines.vision_tags import tag_segments

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")

# high_motion.mp4 / moderate_motion.mp4: synthetic fixtures generated for this classifier
# specifically (no face, no natural checked-in equivalent existed) — regenerate via:
#   ffmpeg -f lavfi -i "mandelbrot=size=160x120:rate=10" -t 2 -pix_fmt yuv420p high_motion.mp4
#   ffmpeg -f lavfi -i "gradients=size=160x120:rate=10:speed=0.02" -t 2 -pix_fmt yuv420p moderate_motion.mp4
# Real measured motion scores on these + the pre-existing fixtures (see vision_tags.py's own
# threshold comment): static_shot.mp4 ~0.0, moderate_motion.mp4 ~0.0027, high_motion.mp4 ~0.0185.


def _tag_whole_clip(filename: str, duration_sec: float, with_faces: bool) -> str:
    path = os.path.join(FIXTURES, filename)
    faces = detect_faces(path) if with_faces else []
    tags = tag_segments(path, [{"start_sec": 0.0, "end_sec": duration_sec}], faces)
    assert len(tags) == 1
    return tags[0]["tag"]


def test_face_dominant_scene_tags_as_talking_head():
    # one_face.mp4: a looped static photo of one face (test_faces.py's own fixture) — a
    # dominant, persistent face should win regardless of the scene's motion being ~0, since a
    # real person talking to camera can also have very little motion.
    assert _tag_whole_clip("one_face.mp4", 3.0, with_faces=True) == "talking_head"


def test_no_face_no_motion_tags_as_static():
    # with_faces=False: these fixtures have no face (test_faces.py already confirms
    # static_shot.mp4 detects zero tracks) — skipping the real detection pass here is just
    # avoiding a redundant mediapipe inference, not a different code path than production.
    assert _tag_whole_clip("static_shot.mp4", 2.0, with_faces=False) == "static"


def test_no_face_moderate_motion_tags_as_b_roll():
    assert _tag_whole_clip("moderate_motion.mp4", 2.0, with_faces=False) == "b_roll"


def test_no_face_high_motion_tags_as_action():
    assert _tag_whole_clip("high_motion.mp4", 2.0, with_faces=False) == "action"


def test_no_scenes_returns_no_tags_not_a_crash():
    assert tag_segments(os.path.join(FIXTURES, "static_shot.mp4"), [], []) == []


def test_tags_one_segment_per_scene_not_one_flat_tag_for_the_whole_clip():
    # The real regression this whole pipeline exists to fix: every clip used to get exactly one
    # "b_roll" tag spanning its full duration regardless of content. A clip with two structurally
    # different scenes (a face-dominant one, a high-motion one) must get two distinct tags.
    static_path = os.path.join(FIXTURES, "static_shot.mp4")
    scenes = [{"start_sec": 0.0, "end_sec": 1.0}, {"start_sec": 1.0, "end_sec": 2.0}]
    # Reuse the same clip for both scenes but fabricate face detections only in the first half —
    # isolates the "different scenes get different tags" behavior from needing two real videos.
    fake_faces = [{"track_id": "f1", "frames": [{"time_sec": 0.2, "bbox": [0.3, 0.3, 0.3, 0.3]}, {"time_sec": 0.7, "bbox": [0.3, 0.3, 0.3, 0.3]}]}]
    tags = tag_segments(static_path, scenes, fake_faces)

    assert len(tags) == 2
    assert tags[0]["tag"] == "talking_head"
    assert tags[1]["tag"] == "static"  # no face in [1.0, 2.0), no motion either
