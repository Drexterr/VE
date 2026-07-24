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
from ffprobe import has_audio_stream, probe_duration_sec
from pipelines.asr import transcribe
from pipelines.beats import detect_beats
from pipelines.faces import detect_faces
from pipelines.scenes import detect_scenes
from pipelines.vision_tags import tag_segments
from storage import download_to_file

INGEST_QUEUE_KEY = "reels:ingest:queue"


def process_job(payload: dict) -> None:
    media_id = payload["media_id"]
    storage_key = payload["storage_key"]

    with tempfile.TemporaryDirectory() as tmp_dir:
        local_path = os.path.join(tmp_dir, "media")
        try:
            download_to_file(storage_key, local_path)
            duration_sec = probe_duration_sec(local_path)
            has_audio = has_audio_stream(local_path)

            transcript = transcribe(local_path) if has_audio else []
            scenes = detect_scenes(local_path, duration_sec)
            tags = tag_segments(local_path, duration_sec)
            beats = detect_beats(local_path, has_audio)
            faces = detect_faces(local_path)

            post_analysis(media_id, transcript, scenes, tags, beats, faces)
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
