"""AI cutout queue consumer (FR-15 / ADR-009). Same shape as job_queue/consumer.py's ingest
consumer — a separate process/queue rather than folding into the ingest consumer, because cutout
jobs are user-triggered and paid (ADR-008), not an automatic ingest-time step, and a slow cutout
job backing up should never delay unrelated media ingest (or vice versa).

Runs as its own process: `python job_queue/cutout_consumer.py` (mirrors how consumer.py is run).
Follows ADR-013's crash-isolation rule verbatim: neither a matting failure nor a failure while
*reporting* that failure may propagate past run()'s loop.
"""

import json
import os
import tempfile

import redis

from callback import post_cutout_failed, post_cutout_ready
from config import config
from pipelines.matte import matte_video
from storage import download_to_file, upload_file

CUTOUT_QUEUE_KEY = "reels:cutout:queue"


def process_job(payload: dict) -> None:
    cutout_id = payload["cutout_id"]
    storage_key = payload["storage_key"]
    in_point_sec = payload["in_point_sec"]
    out_point_sec = payload["out_point_sec"]

    with tempfile.TemporaryDirectory() as tmp_dir:
        local_input = os.path.join(tmp_dir, "input")
        local_output = os.path.join(tmp_dir, "matte.webm")
        try:
            download_to_file(storage_key, local_input)
            matte_video(local_input, local_output, in_point_sec, out_point_sec)

            matte_key = f"mattes/{cutout_id}.webm"
            upload_file(local_output, matte_key)
            post_cutout_ready(cutout_id, matte_key)
        except Exception as exc:  # noqa: BLE001 — any failure marks the cutout failed, never half-applies
            try:
                post_cutout_failed(cutout_id, str(exc))
            except Exception as callback_exc:  # noqa: BLE001 — see ADR-013: failure-reporting needs its own failure handling
                print(f"[cutout-consumer] could not report failure for {cutout_id}: {callback_exc}")


def run() -> None:
    client = redis.Redis.from_url(config.redis_url)
    print("cutout consumer started, waiting for jobs...")
    while True:
        _, raw = client.brpop(CUTOUT_QUEUE_KEY)
        try:
            payload = json.loads(raw)
            process_job(payload)
        except Exception as exc:  # noqa: BLE001 — one bad job must never kill the consumer loop (ADR-013)
            print(f"[cutout-consumer] unhandled error processing job: {exc}")


if __name__ == "__main__":
    run()
