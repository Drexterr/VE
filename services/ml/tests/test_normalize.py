import os
import subprocess
import uuid

import pytest

from ffprobe import probe_codec_info
from pipelines.normalize import is_canonical, normalize_video, NormalizationError
from storage import download_to_file, upload_file

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


# is_canonical is a pure function over a plain dict — fast, deterministic unit tests, no ffmpeg
# needed (mirrors apps/api's attempt-policy.test.ts: separate the pure decision from the
# real-ffmpeg-execution tests below).
def _info(**overrides) -> dict:
    base = {
        "codec_name": "h264",
        "pix_fmt": "yuv420p",
        "r_frame_rate": 30.0,
        "avg_frame_rate": 30.0,
        "has_audio": True,
        "audio_codec_name": "aac",
    }
    base.update(overrides)
    return base


def test_is_canonical_true_for_h264_yuv420p_cfr_aac():
    assert is_canonical(_info()) is True


def test_is_canonical_true_for_silent_h264_source_no_audio_codec_check_applies():
    assert is_canonical(_info(has_audio=False, audio_codec_name=None)) is True


def test_is_canonical_false_for_non_h264_codec():
    assert is_canonical(_info(codec_name="mpeg4")) is False


def test_is_canonical_false_for_non_yuv420p_pixel_format():
    assert is_canonical(_info(pix_fmt="yuv444p")) is False


def test_is_canonical_false_for_non_aac_audio():
    assert is_canonical(_info(audio_codec_name="mp3")) is False


def test_is_canonical_false_when_r_and_avg_frame_rate_diverge_vfr():
    # The actual VFR signature: the stream's declared rate and its actual-frames/duration
    # average disagree by more than rounding noise.
    assert is_canonical(_info(r_frame_rate=30.0, avg_frame_rate=24.7)) is False


def test_is_canonical_false_for_an_undeterminable_frame_rate():
    # ffprobe reports "0/0" (parsed to 0.0 by ffprobe.py's _parse_rational) when it can't
    # determine a rate at all — treated as untrustworthy, not as "close enough to itself".
    assert is_canonical(_info(r_frame_rate=0.0, avg_frame_rate=0.0)) is False


def test_is_canonical_tolerates_tiny_rational_rounding_between_r_and_avg():
    assert is_canonical(_info(r_frame_rate=30.0, avg_frame_rate=29.98)) is True


# --- Real ffmpeg/ffprobe below: no mocking, per TESTING.md. ---


def test_probe_codec_info_reads_the_real_committed_fixture():
    info = probe_codec_info(os.path.join(FIXTURES, "static_shot.mp4"))
    assert info["codec_name"] == "h264"
    assert info["pix_fmt"] == "yuv420p"
    assert info["has_audio"] is False
    assert is_canonical(info) is True  # this fixture should never need transcoding


def _build_non_canonical_fixture(tmp_path, with_audio: bool) -> str:
    """mpeg4 (not h264) is enough on its own to make is_canonical false — a real, decodable,
    non-exotic codec mismatch, not a contrived edge case."""
    output_path = str(tmp_path / "non_canonical.mp4")
    args = ["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=size=160x120:duration=1:rate=12"]
    if with_audio:
        args += ["-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "mp3", "-shortest"]
    args += ["-c:v", "mpeg4", "-pix_fmt", "yuv420p", output_path]
    subprocess.run(args, capture_output=True, check=True)
    return output_path


def test_normalize_video_transcodes_a_non_h264_source_to_canonical_h264(tmp_path):
    source = _build_non_canonical_fixture(tmp_path, with_audio=False)
    before = probe_codec_info(source)
    assert is_canonical(before) is False  # mpeg4, not h264 — confirms the fixture actually exercises the path

    output_path = str(tmp_path / "normalized.mp4")
    normalize_video(source, output_path, has_audio=before["has_audio"])

    after = probe_codec_info(output_path)
    assert is_canonical(after) is True  # full round-trip: the transcoded output is now canonical


def test_normalize_video_canonicalizes_non_aac_audio_too(tmp_path):
    source = _build_non_canonical_fixture(tmp_path, with_audio=True)
    before = probe_codec_info(source)
    assert before["has_audio"] is True
    assert before["audio_codec_name"] == "mp3"

    output_path = str(tmp_path / "normalized.mp4")
    normalize_video(source, output_path, has_audio=True)

    after = probe_codec_info(output_path)
    assert after["audio_codec_name"] == "aac"
    assert is_canonical(after) is True


def test_normalize_video_no_audio_source_produces_a_silent_canonical_output(tmp_path):
    source = _build_non_canonical_fixture(tmp_path, with_audio=False)
    output_path = str(tmp_path / "normalized.mp4")
    normalize_video(source, output_path, has_audio=False)

    after = probe_codec_info(output_path)
    assert after["has_audio"] is False
    assert is_canonical(after) is True


def test_normalize_video_raises_on_an_unreadable_input(tmp_path):
    bogus = str(tmp_path / "not-a-video.txt")
    with open(bogus, "w") as f:
        f.write("not a video file")

    with pytest.raises(NormalizationError):
        normalize_video(bogus, str(tmp_path / "out.mp4"), has_audio=False)


def test_normalize_then_overwrite_storage_key_round_trips_through_real_minio(tmp_path):
    """Requires a real S3-compatible endpoint reachable at config.s3_endpoint (docker compose up
    -d minio). Exercises the exact real sequence job_queue/consumer.py runs for a non-canonical
    upload — download, probe, transcode, upload back to the SAME key — same overwrite-in-place
    precedent pipelines/image_to_video.py already established, proven here against real object
    storage rather than just local files (test_normalize_video_* above never touch storage.py at
    all)."""
    source = _build_non_canonical_fixture(tmp_path, with_audio=False)
    storage_key = f"test-normalize/{uuid.uuid4()}.mp4"
    upload_file(source, storage_key)

    downloaded_path = str(tmp_path / "downloaded.mp4")
    download_to_file(storage_key, downloaded_path)
    info = probe_codec_info(downloaded_path)
    assert is_canonical(info) is False

    normalized_path = str(tmp_path / "normalized.mp4")
    normalize_video(downloaded_path, normalized_path, has_audio=info["has_audio"])
    upload_file(normalized_path, storage_key)  # overwrite, same key

    redownloaded_path = str(tmp_path / "redownloaded.mp4")
    download_to_file(storage_key, redownloaded_path)
    assert is_canonical(probe_codec_info(redownloaded_path)) is True
