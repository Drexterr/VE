"""Converts an uploaded still image into a short, Reels-spec video clip.

Real gap this closes: the ingest pipeline (job_queue/consumer.py) assumed every upload was
already a video — `ffprobe -show_format` has no `duration` key for a still image, so
`probe_duration_sec` would raise a bare `KeyError` on any image upload, crashing the job (caught
by ADR-013's guard, but the media would just sit at status='failed' with an opaque error).
Detecting an image upload and converting it here means every downstream consumer (compile.ts,
the render worker, the manual timeline UI) keeps treating "a clip" as "some video file with
in/out points" — no special-casing needed anywhere else.

A static hold would read as a frozen photo, not a Reel — `zoompan` bakes in a slow, subtle
Ken Burns push-in so a photo-only project still has motion.

Confirmed live: the render compiler (apps/api's compile.ts) unconditionally emits an `atrim` on
every clip's `:a` stream — it assumes every source media has audio, with no silent-video
fallback. A video-only ffmpeg output (the natural result of converting a still image, which has
no audio to carry over) makes ffmpeg's filtergraph fail with "matches no streams" the moment a
photo clip reaches render. Muxing in a silent `anullsrc` track here — rather than teaching
compile.ts to special-case audio-less clips — keeps the same "photos look like any other clip to
every downstream consumer" property the rest of this module is built around.
"""

import os
import subprocess

IMAGE_CLIP_DURATION_SEC = 4.0
_FPS = 30
_WIDTH = 1080
_HEIGHT = 1920
# Oversample well past the target before zoompan crops into it, so the push-in doesn't visibly
# pixelate by the final frame (zoompan reads from the same static upscaled frame throughout).
_OVERSAMPLE_WIDTH = _WIDTH * 3
_OVERSAMPLE_HEIGHT = _HEIGHT * 3
_ZOOM_END = 1.15  # 15% push-in over the clip


class ImageConversionError(Exception):
    pass


def convert_image_to_clip(image_path: str, output_path: str, duration_sec: float = IMAGE_CLIP_DURATION_SEC) -> None:
    total_frames = int(duration_sec * _FPS)
    zoom_increment = (_ZOOM_END - 1.0) / total_frames
    filter_complex = (
        f"scale={_OVERSAMPLE_WIDTH}:{_OVERSAMPLE_HEIGHT}:force_original_aspect_ratio=increase,"
        f"crop={_OVERSAMPLE_WIDTH}:{_OVERSAMPLE_HEIGHT},"
        f"zoompan=z='min(zoom+{zoom_increment},{_ZOOM_END})':d={total_frames}:s={_WIDTH}x{_HEIGHT}:fps={_FPS},"
        f"format=yuv420p"
    )
    result = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loop",
            "1",
            "-i",
            image_path,
            "-f",
            "lavfi",
            "-i",
            "anullsrc=channel_layout=stereo:sample_rate=44100",
            "-vf",
            filter_complex,
            "-t",
            str(duration_sec),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            "-movflags",
            "+faststart",
            output_path,
        ],
        capture_output=True,
    )
    if result.returncode != 0:
        raise ImageConversionError(f"ffmpeg image-to-video conversion failed: {result.stderr.decode(errors='replace')[-2000:]}")


# Extensions the ingest consumer routes through this conversion instead of the normal video
# understanding pipeline (ASR/scene/beat/face detection don't apply to a single still frame).
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tiff"}


def is_image_upload(storage_key: str) -> bool:
    return os.path.splitext(storage_key)[1].lower() in IMAGE_EXTENSIONS
