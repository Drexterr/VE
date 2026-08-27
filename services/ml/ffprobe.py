import json
import subprocess


def probe_duration_sec(path: str) -> float:
    result = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", path],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(json.loads(result.stdout)["format"]["duration"])


def has_audio_stream(path: str) -> bool:
    result = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_streams", "-select_streams", "a", path],
        capture_output=True,
        text=True,
        check=True,
    )
    return len(json.loads(result.stdout).get("streams", [])) > 0


def _parse_rational(value: str) -> float:
    """ffprobe reports frame rates as a rational string ('30000/1001', '30/1', or '0/0' for an
    undeterminable rate) rather than a plain float — never hand this to float() directly."""
    num, _, den = value.partition("/")
    denominator = float(den) if den else 1.0
    return float(num) / denominator if denominator else 0.0


def probe_codec_info(path: str) -> dict:
    """pipelines/normalize.py's only source of truth for "does this upload need transcoding
    before anything downstream touches it" — codec/pixel-format/frame-rate for the first video
    stream, plus whether/what codec the audio (if any) is in. `r_frame_rate` (the stream's
    declared/nominal rate) and `avg_frame_rate` (computed from actual frame count ÷ duration)
    are reported separately on purpose: for genuinely variable-frame-rate source, these two
    diverge — a single averaged "fps" number (e.g. OpenCV's `CAP_PROP_FPS`, which the other
    pipelines use for frame-sampling convenience) can't tell CFR from VFR by itself.
    """
    result = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_streams", path],
        capture_output=True,
        text=True,
        check=True,
    )
    streams = json.loads(result.stdout).get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if video is None:
        raise ValueError(f"no video stream found: {path}")
    return {
        "codec_name": video.get("codec_name"),
        "pix_fmt": video.get("pix_fmt"),
        "r_frame_rate": _parse_rational(video.get("r_frame_rate", "0/0")),
        "avg_frame_rate": _parse_rational(video.get("avg_frame_rate", "0/0")),
        "has_audio": audio is not None,
        "audio_codec_name": audio.get("codec_name") if audio else None,
    }
