import os
import subprocess

from pipelines.proxy import compute_waveform_peaks, generate_proxy, generate_thumbnail

FIXTURES = os.path.join(os.path.dirname(__file__), "fixtures")


def _probe_dimensions(path: str) -> tuple[int, int]:
    result = subprocess.run(
        ["ffprobe", "-v", "quiet", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=s=x:p=0", path],
        capture_output=True,
        text=True,
        check=True,
    )
    width, height = result.stdout.strip().split("x")
    return int(width), int(height)


def test_generate_proxy_produces_a_valid_downscaled_video(tmp_path):
    output_path = str(tmp_path / "proxy.mp4")
    generate_proxy(os.path.join(FIXTURES, "static_shot.mp4"), output_path)

    assert os.path.exists(output_path)
    assert os.path.getsize(output_path) > 0
    width, height = _probe_dimensions(output_path)
    # PROXY_MAX_DIMENSION=480 — every dimension must be at or below it (aspect-preserving fit,
    # not a fixed 9:16 canvas the way a render output is).
    assert max(width, height) <= 480


def test_generate_thumbnail_produces_a_single_valid_image(tmp_path):
    output_path = str(tmp_path / "thumb.jpg")
    generate_thumbnail(os.path.join(FIXTURES, "static_shot.mp4"), output_path, at_sec=0.5)

    assert os.path.exists(output_path)
    assert os.path.getsize(output_path) > 0
    width, height = _probe_dimensions(output_path)
    assert width <= 480


def test_compute_waveform_peaks_returns_normalized_peaks_for_real_audio():
    peaks = compute_waveform_peaks(os.path.join(FIXTURES, "beat_120bpm.wav"), has_audio=True)

    assert peaks is not None
    assert len(peaks) > 0
    assert max(peaks) == 1.0  # normalized to the clip's own loudest bucket
    assert all(0.0 <= p <= 1.0 for p in peaks)


def test_compute_waveform_peaks_no_audio_returns_none_not_empty_list():
    # Mirrors detect_beats' has_audio contract (pipelines/beats.py) — a real absence, not a
    # zero-length result a UI might render as a flat line and mistake for "silent but present."
    assert compute_waveform_peaks(os.path.join(FIXTURES, "static_shot.mp4"), has_audio=False) is None
