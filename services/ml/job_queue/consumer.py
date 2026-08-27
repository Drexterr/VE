"""Ingest queue consumer. Runs as its own process (mirrors Ode's stateless-worker pattern —
ARCHITECTURE.md ADR precedent: no in-memory state, all coordination through Redis).

Reads jobs pushed by apps/api's `enqueueIngestJob` (plain Redis LPUSH, not BullMQ — see
apps/api/src/queue/index.ts for why the ingest queue deliberately isn't BullMQ) via BRPOP,
so multiple consumer processes can run concurrently with no double-processing, same guarantee
BullMQ/BRPOP give in the TS side.
"""

import json
import os
import tempfile

import redis

from callback import post_analysis, post_failure
from config import config
from ffprobe import has_audio_stream, probe_codec_info, probe_duration_sec
from pipelines.asr import transcribe
from pipelines.beats import detect_beats
from pipelines.faces import detect_faces
from pipelines.image_to_video import convert_image_to_clip, is_image_upload, IMAGE_CLIP_DURATION_SEC
from pipelines.normalize import is_canonical, normalize_video
from pipelines.proxy import compute_waveform_peaks, generate_proxy, generate_thumbnail
from pipelines.scenes import detect_scenes
from pipelines.vision_tags import tag_segments
from storage import download_to_file, upload_file

INGEST_QUEUE_KEY = "reels:ingest:queue"


def _generate_preview_assets(local_path: str, media_id: str, duration_sec: float, has_audio: bool, tmp_dir: str) -> dict:
    """P0 preview/proxy pipeline: a low-res proxy, a thumbnail, and waveform peaks, uploaded
    alongside the source media. Shared by both the normal-video path and the image-upload path
    below (called on `converted_path`, the now-video clip) rather than duplicated — a proxy/
    thumbnail/waveform means the same thing for either kind of upload once there's a video file
    to generate them from.
    """
    proxy_path = os.path.join(tmp_dir, "proxy.mp4")
    thumbnail_path = os.path.join(tmp_dir, "thumbnail.jpg")

    generate_proxy(local_path, proxy_path)
    # A frame near the start (but not literally frame 0, which is sometimes a black/fade-in
    # frame) makes a more representative thumbnail — 10% into the clip, capped at 1s so a very
    # long clip's thumbnail isn't oddly delayed.
    generate_thumbnail(local_path, thumbnail_path, at_sec=min(1.0, duration_sec * 0.1))

    proxy_key = f"proxies/{media_id}.mp4"
    thumbnail_key = f"thumbnails/{media_id}.jpg"
    upload_file(proxy_path, proxy_key)
    upload_file(thumbnail_path, thumbnail_key)

    waveform_peaks = compute_waveform_peaks(local_path, has_audio) if has_audio else None

    return {"proxy_key": proxy_key, "thumbnail_key": thumbnail_key, "waveform_peaks": waveform_peaks}


def process_job(payload: dict) -> None:
    media_id = payload["media_id"]
    storage_key = payload["storage_key"]

    with tempfile.TemporaryDirectory() as tmp_dir:
        local_path = os.path.join(tmp_dir, "media")
        try:
            download_to_file(storage_key, local_path)

            if is_image_upload(storage_key):
                # A still image has no video understanding to run — no ASR (no audio), no scene
                # cuts, no beat grid, no face tracking (across zero motion). Converting to a
                # short clip first means every *other* consumer of media (compile.ts, the
                # timeline UI, apply_preset) keeps treating "a clip" as "a video with in/out
                # points" with zero special-casing — this is the only place that needs to know
                # the upload started life as a photo.
                converted_path = os.path.join(tmp_dir, "converted.mp4")
                convert_image_to_clip(local_path, converted_path)
                upload_file(converted_path, storage_key)  # overwrite: this key is now a video

                duration_sec = IMAGE_CLIP_DURATION_SEC
                preview_assets = _generate_preview_assets(converted_path, media_id, duration_sec, has_audio=False, tmp_dir=tmp_dir)
                post_analysis(
                    media_id,
                    transcript=[],
                    scenes=[{"start_sec": 0.0, "end_sec": duration_sec}],
                    tags=[],
                    beats=None,
                    faces=[],
                    duration_sec=duration_sec,
                    **preview_assets,
                )
                return

            # P1 review "media normalization": canonicalize codec/pixel-format/frame-rate
            # BEFORE any other pipeline reads this file — everything below (ASR, scenes, beats,
            # faces, vision tags, proxy/thumbnail/waveform, and eventually apps/api's render
            # worker, which downloads the same storage_key) then operates on a known-good file
            # with zero additional wiring. Overwrites storage_key in place, same precedent
            # convert_image_to_clip above already established for image uploads.
            codec_info = probe_codec_info(local_path)
            if not is_canonical(codec_info):
                normalized_path = os.path.join(tmp_dir, "normalized.mp4")
                normalize_video(local_path, normalized_path, has_audio=codec_info["has_audio"])
                upload_file(normalized_path, storage_key)
                local_path = normalized_path

            duration_sec = probe_duration_sec(local_path)
            has_audio = has_audio_stream(local_path)

            transcript = transcribe(local_path) if has_audio else []
            scenes = detect_scenes(local_path, duration_sec)
            beats = detect_beats(local_path, has_audio)
            faces = detect_faces(local_path)
            # tag_segments classifies each detected scene (not an arbitrary fixed window) and
            # reuses the face detections already computed above rather than a second detection
            # pass over the video — real per-shot tags now, not the old "always b_roll" stub.
            tags = tag_segments(local_path, scenes, faces)
            preview_assets = _generate_preview_assets(local_path, media_id, duration_sec, has_audio, tmp_dir)

            post_analysis(media_id, transcript, scenes, tags, beats, faces, duration_sec, **preview_assets)
        except Exception as exc:  # noqa: BLE001 — any pipeline failure marks media failed, never half-applies
            try:
                post_failure(media_id, str(exc))
            except Exception as callback_exc:  # noqa: BLE001
                # The API itself is unreachable (confirmed live: this happened when the API
                # process had crashed). Nothing more we can do for this job — the media row
                # stays "pending" rather than getting a wrong status — but this consumer must
                # keep running for the next job rather than die here too.
                print(f"[consumer] could not report failure for {media_id}: {callback_exc}")


def run() -> None:
    client = redis.Redis.from_url(config.redis_url)
    print("ingest consumer started, waiting for jobs...")
    while True:
        _, raw = client.brpop(INGEST_QUEUE_KEY)
        try:
            payload = json.loads(raw)
            process_job(payload)
        except Exception as exc:  # noqa: BLE001 — one bad job must never kill the consumer loop
            # Per ARCHITECTURE.md's stateless-worker design, a crashed worker should lose
            # nothing recoverable — but BRPOP is a destructive pop, so a job that fails here
            # (not inside process_job's own try/except, e.g. bad JSON) is simply lost, not
            # retried. Logging it is the best available signal until a dead-letter queue exists.
            print(f"[consumer] unhandled error processing job: {exc}")


if __name__ == "__main__":
    run()
