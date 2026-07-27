import os

from pipelines.faces import detect_faces

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def test_detects_a_single_stable_track_in_one_face_fixture():
    # one_face.mp4: a static photo of a single person's face, looped for 3s at 10fps (see
    # tests/fixtures — regenerate via a public-domain face photo + `ffmpeg -loop 1 -i photo.png
    # -t 3 -r 10 -pix_fmt yuv420p -vf scale=320:320 one_face.mp4` if this fixture ever needs to
    # change). Structural assertion only (TESTING.md Priority 2): exactly one track, and since
    # the source is a static image, the same track should persist across every sampled frame
    # rather than fragmenting.
    tracks = detect_faces(os.path.join(FIXTURES, "one_face.mp4"))

    assert len(tracks) == 1
    assert len(tracks[0]["frames"]) >= 2
    for frame in tracks[0]["frames"]:
        x, y, w, h = frame["bbox"]
        assert 0 <= x <= 1 and 0 <= y <= 1
        assert 0 < w <= 1 and 0 < h <= 1


def test_no_false_positive_tracks_on_a_faceless_clip():
    tracks = detect_faces(os.path.join(FIXTURES, "static_shot.mp4"))
    assert tracks == []
