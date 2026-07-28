import os
import subprocess

from pipelines.matte import MatteError, matte_video

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def _probe_has_alpha(path: str) -> bool:
    # Confirmed live (this session): ffmpeg's default "vp9" decoder does NOT surface the WebM
    # alpha side-channel (decodes as plain yuv420p even though encode-time metadata says
    # alpha_mode=1) — only the libvpx-vp9 decoder does. compile.ts's matte-compositing path forces
    # this decoder explicitly for the same reason; this test does the same to actually verify the
    # alpha channel round-trips, not just that *some* file got written.
    out = subprocess.run(
        ["ffmpeg", "-y", "-c:v", "libvpx-vp9", "-i", path, "-pix_fmt", "rgba", "-frames:v", "1", "-update", "1", f"{path}.png"],
        capture_output=True,
    )
    assert out.returncode == 0, out.stderr.decode()

    import cv2
    import numpy as np

    frame = cv2.imread(f"{path}.png", cv2.IMREAD_UNCHANGED)
    os.remove(f"{path}.png")
    assert frame.shape[2] == 4
    alpha_values = np.unique(frame[:, :, 3])
    return len(alpha_values) > 1  # more than "uniformly opaque" — real per-pixel matting


def test_mattes_a_range_of_the_fixture_into_a_real_alpha_webm(tmp_path):
    output_path = str(tmp_path / "matte.webm")
    matte_video(os.path.join(FIXTURES, "one_face.mp4"), output_path, 0, 1.5)

    assert os.path.exists(output_path)
    assert os.path.getsize(output_path) > 0
    assert _probe_has_alpha(output_path)


def test_raises_matte_error_for_an_empty_time_range(tmp_path):
    output_path = str(tmp_path / "matte.webm")
    try:
        matte_video(os.path.join(FIXTURES, "one_face.mp4"), output_path, 10, 10.1)
        assert False, "expected MatteError for a range past the fixture's duration"
    except MatteError:
        pass
