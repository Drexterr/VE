import httpx

from config import config

# ADR-017: these callbacks hit internal-only API endpoints (they can mark arbitrary media/
# cutouts ready or failed) — gated behind a shared secret, not a per-user token, since the ML
# sidecar has no concept of the end user at all.
_HEADERS = {"X-Internal-Token": config.internal_api_token}


def post_analysis(
    media_id: str,
    transcript,
    scenes,
    tags,
    beats,
    faces,
    duration_sec: float,
    proxy_key: str | None = None,
    thumbnail_key: str | None = None,
    waveform_peaks: list[float] | None = None,
) -> None:
    httpx.post(
        f"{config.api_callback_url}/media/{media_id}/analysis",
        json={
            "transcript": transcript,
            "scenes": scenes,
            "tags": tags,
            "beats": beats,
            "faces": faces,
            "duration_sec": duration_sec,
            "proxy_key": proxy_key,
            "thumbnail_key": thumbnail_key,
            "waveform_peaks": waveform_peaks,
        },
        headers=_HEADERS,
        timeout=30,
    ).raise_for_status()


def post_failure(media_id: str, error_msg: str) -> None:
    httpx.post(
        f"{config.api_callback_url}/media/{media_id}/failed",
        json={"error_msg": error_msg},
        headers=_HEADERS,
        timeout=30,
    ).raise_for_status()


def post_cutout_ready(cutout_id: str, matte_key: str) -> None:
    httpx.post(
        f"{config.api_callback_url}/internal/cutouts/{cutout_id}/ready",
        json={"matte_key": matte_key},
        headers=_HEADERS,
        timeout=30,
    ).raise_for_status()


def post_cutout_failed(cutout_id: str, error_msg: str) -> None:
    httpx.post(
        f"{config.api_callback_url}/internal/cutouts/{cutout_id}/failed",
        json={"error_msg": error_msg},
        headers=_HEADERS,
        timeout=30,
    ).raise_for_status()
