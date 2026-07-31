import json
import os
import subprocess

from ffprobe import probe_duration_sec
from pipelines.image_to_video import (
    IMAGE_CLIP_DURATION_SEC,
    ImageConversionError,
    convert_image_to_clip,
    is_image_upload,
)


def _make_test_image(path: str) -> None:
    # Synthetic fixture generated at test time (same precedent as test_scenes.py's lavfi color
    # sources) rather than a checked-in binary — a single flat-color frame is enough to exercise
    # the real ffmpeg scale/crop/zoompan filter graph without needing a real photo.
    result = subprocess.run(
        ["ffmpeg", "-y", "-f", "lavfi", "-i", "color=c=blue:s=640x480", "-frames:v", "1", path],
        capture_output=True,
    )
    assert result.returncode == 0, result.stderr.decode(errors="replace")


def _probe_dimensions(path: str) -> tuple[int, int]:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", path],
        capture_output=True,
    )
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    stream = json.loads(result.stdout)["streams"][0]
    return stream["width"], stream["height"]


def _has_audio_stream(path: str) -> bool:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "json", path],
        capture_output=True,
    )
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    return len(json.loads(result.stdout)["streams"]) > 0


def test_converts_a_still_image_into_a_reels_spec_clip(tmp_path):
    image_path = str(tmp_path / "photo.png")
    output_path = str(tmp_path / "clip.mp4")
    _make_test_image(image_path)

    convert_image_to_clip(image_path, output_path)

    assert os.path.exists(output_path)
    assert os.path.getsize(output_path) > 0

    width, height = _probe_dimensions(output_path)
    assert (width, height) == (1080, 1920)

    duration = probe_duration_sec(output_path)
    assert abs(duration - IMAGE_CLIP_DURATION_SEC) < 0.2

    # Real bug found via a live end-to-end render: compile.ts's ffmpeg filtergraph unconditionally
    # atrims every clip's audio stream, so a video-only output makes any photo-only reel fail to
    # render with "matches no streams". A silent track keeps photo clips indistinguishable from
    # real footage to every downstream consumer.
    assert _has_audio_stream(output_path)


def test_converts_with_a_custom_duration(tmp_path):
    image_path = str(tmp_path / "photo.png")
    output_path = str(tmp_path / "clip.mp4")
    _make_test_image(image_path)

    convert_image_to_clip(image_path, output_path, duration_sec=2.0)

    duration = probe_duration_sec(output_path)
    assert abs(duration - 2.0) < 0.2


def test_raises_image_conversion_error_for_a_nonexistent_source(tmp_path):
    output_path = str(tmp_path / "clip.mp4")
    try:
        convert_image_to_clip(str(tmp_path / "does_not_exist.png"), output_path)
        assert False, "expected ImageConversionError for a missing source image"
    except ImageConversionError:
        pass


def test_is_image_upload_detects_known_image_extensions():
    assert is_image_upload("uploads/abc123.jpg")
    assert is_image_upload("uploads/abc123.PNG")
    assert is_image_upload("uploads/abc123.webp")


def test_is_image_upload_rejects_video_extensions():
    assert not is_image_upload("uploads/abc123.mp4")
    assert not is_image_upload("uploads/abc123.mov")
