import os
import tempfile

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from config import config
from ffprobe import has_audio_stream, probe_duration_sec
from pipelines.reference_profile import StructuralProfile, build_structural_profile

app = FastAPI(title="Reels AI Editor — ML Sidecar")

# Phase 3 / ADR-002: a reference clip is short-form by definition (it's a Reel) — these caps are
# a sanity/abuse guard, not a real limit any legitimate reference URL should ever hit. Rejecting
# outright rather than silently truncating: a truncated analysis would produce a structural
# profile that looks valid but describes only part of the actual reference.
MAX_REFERENCE_DOWNLOAD_BYTES = 100 * 1024 * 1024
MAX_REFERENCE_DURATION_SEC = 180.0


class AnalyzeReferenceRequest(BaseModel):
    media_url: str


class AnalyzeReferenceResponse(BaseModel):
    structural_profile: StructuralProfile


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/analyze/reference", response_model=AnalyzeReferenceResponse)
def analyze_reference(req: AnalyzeReferenceRequest) -> AnalyzeReferenceResponse:
    """Phase 3 (ADR-002): fetches `media_url` (already resolved by apps/api's
    ReferenceMetadataClient to an *official* source — this endpoint doesn't know or care which
    platform it came from), runs the same understanding pipelines Phase 0/1 already built against
    it, and returns only the abstracted structural profile. The downloaded file is deleted in a
    `finally` block no matter how this function exits — it is never written anywhere durable, and
    its bytes never appear in the response.
    """
    with tempfile.TemporaryDirectory() as tmp_dir:
        local_path = os.path.join(tmp_dir, "reference")
        try:
            _download_with_cap(req.media_url, local_path)
            duration_sec = probe_duration_sec(local_path)
            if duration_sec > MAX_REFERENCE_DURATION_SEC:
                raise HTTPException(status_code=422, detail=f"reference clip too long ({duration_sec}s > {MAX_REFERENCE_DURATION_SEC}s cap)")

            has_audio = has_audio_stream(local_path)
            profile = build_structural_profile(local_path, duration_sec, has_audio)
            return AnalyzeReferenceResponse(structural_profile=profile)
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001 — any failure here must still hit the `finally` cleanup below
            raise HTTPException(status_code=502, detail=f"reference analysis failed: {exc}") from exc
        # tempfile.TemporaryDirectory's own __exit__ deletes local_path unconditionally — no
        # separate cleanup needed, and no code path here can skip it.


def _download_with_cap(url: str, dest_path: str) -> None:
    downloaded = 0
    with httpx.stream("GET", url, timeout=30, follow_redirects=True) as response:
        response.raise_for_status()
        with open(dest_path, "wb") as f:
            for chunk in response.iter_bytes():
                downloaded += len(chunk)
                if downloaded > MAX_REFERENCE_DOWNLOAD_BYTES:
                    raise ValueError(f"reference media exceeded {MAX_REFERENCE_DOWNLOAD_BYTES} byte cap")
                f.write(chunk)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=config.port)
