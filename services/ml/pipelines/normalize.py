"""Ingest-time codec/frame-rate normalization (P1 review: "media normalization" — codec/
frame-rate; loudness is a separate, not-yet-built follow-up, see DECISIONS.md ADR-025).

Real gap this closes: nothing in the ingest pipeline ever inspected the uploaded file's codec,
pixel format, or frame-rate constancy before handing it to every downstream consumer. Two
concrete, live mechanisms this causes:

1. pipelines/faces.py, pipelines/vision_tags.py, and pipelines/matte.py all convert between
   seconds and frame index using OpenCV's `cap.get(CAP_PROP_FPS)` — a single averaged number
   that does not track true per-frame timing for variable-frame-rate (VFR) source. matte.py's
   frame-index math specifically can desync an AI-cutout matte from the original audio for VFR
   footage (a real correctness bug for that combination, not hypothetical).
2. An exotic-but-decodable codec/pixel-format ffmpeg can technically read but that behaves
   oddly in a filtergraph surfaces as an opaque ffmpeg error at RENDER time — on a paid render
   job — rather than being caught at ingest, before any credits are spent.

Fix: probe every real video upload (ffprobe.py's probe_codec_info) and, unless it's already
h264/yuv420p/aac(or silent)/constant-frame-rate, transcode it to that canonical shape before any
other pipeline (ASR, scenes, beats, faces, vision tags, proxy/thumbnail/waveform) touches it —
same "normalize once at ingest, every downstream consumer benefits for free" shape as ADR-019's
preview/proxy pipeline, and the same overwrite-storage_key-in-place precedent
pipelines/image_to_video.py already established for a still-image upload (there, image -> video;
here, non-canonical video -> canonical video). Zero downstream code (render-worker.ts's
downloadToFile, every Python pipeline) needs to know normalization happened — they all just keep
reading `media.storage_key` as before.

Deliberately does NOT force a specific target frame rate (e.g. always 30fps) — only that
whatever rate the source already has becomes *constant*. Forcing a fixed rate on already-fine
CFR footage (a 24fps CFR upload has no VFR-drift problem at all) would be unnecessary re-encode
cost/quality loss for no correctness benefit. Cross-clip frame-rate mismatch within one EDL
(a 24fps clip cut next to a 60fps clip) is a RENDER-time concern instead, closed by an explicit
output `-r` on the final encode (apps/api's compile.ts), not by ingest-time normalization.
"""

import subprocess

CANONICAL_CODEC = "h264"
CANONICAL_PIX_FMT = "yuv420p"
CANONICAL_AUDIO_CODEC = "aac"
# r_frame_rate (the stream's declared/nominal rate) vs avg_frame_rate (actual frame count ÷
# duration) diverge for VFR source — this is the tolerance for calling them "the same" rather
# than requiring bit-exact equality, since real-world CFR encodes can carry tiny rational-rounding
# differences between the two (e.g. 30/1 vs 30000/1000 muxed slightly differently) that don't
# reflect any actual variability.
FRAME_RATE_TOLERANCE = 0.05


class NormalizationError(Exception):
    pass


def is_canonical(info: dict) -> bool:
    if info["codec_name"] != CANONICAL_CODEC or info["pix_fmt"] != CANONICAL_PIX_FMT:
        return False
    if info["has_audio"] and info["audio_codec_name"] != CANONICAL_AUDIO_CODEC:
        return False
    if info["r_frame_rate"] <= 0 or info["avg_frame_rate"] <= 0:
        return False  # an undeterminable rate is exactly the "can't trust this" case normalization exists for
    return abs(info["r_frame_rate"] - info["avg_frame_rate"]) <= FRAME_RATE_TOLERANCE


def normalize_video(input_path: str, output_path: str, has_audio: bool) -> None:
    """`-vsync cfr` (constant frame rate output, no explicit `-r`) is the whole fix for VFR: it
    resamples to constant-interval frames at ffmpeg's own inferred rate (the input's average
    rate) rather than passing variable inter-frame gaps straight through — deliberately not
    pinning a specific target rate, see the module docstring's "Deliberately does NOT" note.
    """
    args = [
        "ffmpeg",
        "-y",
        "-i",
        input_path,
        "-c:v",
        "libx264",
        "-pix_fmt",
        CANONICAL_PIX_FMT,
        "-vsync",
        "cfr",
        *(["-c:a", CANONICAL_AUDIO_CODEC] if has_audio else ["-an"]),
        "-movflags",
        "+faststart",
        output_path,
    ]
    result = subprocess.run(args, capture_output=True)
    if result.returncode != 0:
        raise NormalizationError(f"ffmpeg normalization failed: {result.stderr.decode(errors='replace')[-2000:]}")
