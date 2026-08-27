"""Preview/proxy pipeline (P0, ROADMAP.md): a low-res proxy video, a thumbnail, and downsampled
waveform peaks generated once at ingest time, so the timeline UI can show something and let a
user scrub/preview a clip without needing a full render through apps/api's FFmpeg compiler for
every iteration — closing the "editing currently requires a rendered preview/final" gap.

Unlike compile.ts's render output (always the 9:16 Reels export canvas), a proxy preserves the
source's own aspect ratio — it previews the *original footage*, not the edited composition.
"""

import subprocess

import librosa
import numpy as np

PROXY_MAX_DIMENSION = 480
PROXY_FPS = 24
THUMBNAIL_MAX_DIMENSION = 480
# One peak per bucket across the whole clip — a typical DAW/NLE peak-file granularity, not full
# sample data; enough for a browser to render a recognizable waveform shape cheaply.
WAVEFORM_BUCKET_COUNT = 200


class ProxyGenerationError(Exception):
    pass


def generate_proxy(input_path: str, output_path: str) -> None:
    scale_filter = f"scale='min({PROXY_MAX_DIMENSION},iw)':'min({PROXY_MAX_DIMENSION},ih)':force_original_aspect_ratio=decrease"
    result = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            input_path,
            "-vf",
            scale_filter,
            "-r",
            str(PROXY_FPS),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "30",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-movflags",
            "+faststart",
            output_path,
        ],
        capture_output=True,
    )
    if result.returncode != 0:
        raise ProxyGenerationError(f"ffmpeg proxy generation failed: {result.stderr.decode(errors='replace')[-2000:]}")


def generate_thumbnail(input_path: str, output_path: str, at_sec: float = 0.0) -> None:
    result = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-ss",
            str(max(0.0, at_sec)),
            "-i",
            input_path,
            "-frames:v",
            "1",
            "-vf",
            f"scale='min({THUMBNAIL_MAX_DIMENSION},iw)':-2",
            output_path,
        ],
        capture_output=True,
    )
    if result.returncode != 0:
        raise ProxyGenerationError(f"ffmpeg thumbnail generation failed: {result.stderr.decode(errors='replace')[-2000:]}")


def compute_waveform_peaks(audio_path: str, has_audio: bool) -> list[float] | None:
    """Peak (max abs amplitude) per bucket, normalized to the clip's own loudest bucket so the
    UI can render a full-height waveform regardless of the source's absolute volume. `None` (not
    an empty list) for video with no audio track at all — mirrors detect_beats' has_audio
    contract (pipelines/beats.py) so callers/consumers treat "no waveform" consistently with
    "no beat grid": a real absence, not a zero-length result to render as a flat line.
    """
    if not has_audio:
        return None

    y, sr = librosa.load(audio_path, sr=None, mono=True)
    if len(y) == 0:
        return None

    bucket_size = max(1, len(y) // WAVEFORM_BUCKET_COUNT)
    peaks = [float(np.abs(y[i : i + bucket_size]).max()) for i in range(0, len(y), bucket_size) if len(y[i : i + bucket_size]) > 0]

    peak_max = max(peaks) if peaks else 0.0
    if peak_max > 0:
        peaks = [p / peak_max for p in peaks]
    return peaks
