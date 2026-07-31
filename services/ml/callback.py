import httpx

from config import config


def post_analysis(media_id: str, transcript, scenes, tags, beats, faces, duration_sec: float) -> None:
    httpx.post(
        f"{config.api_callback_url}/media/{media_id}/analysis",
        json={
            "transcript": transcript,
            "scenes": scenes,
            "tags": tags,
            "beats": beats,
            "faces": faces,
            "duration_sec": duration_sec,
        },
        timeout=30,
    ).raise_for_status()


def post_failure(media_id: str, error_msg: str) -> None:
    httpx.post(
        f"{config.api_callback_url}/media/{media_id}/failed",
        json={"error_msg": error_msg},
        timeout=30,
    ).raise_for_status()


def post_cutout_ready(cutout_id: str, matte_key: str) -> None:
    httpx.post(
        f"{config.api_callback_url}/internal/cutouts/{cutout_id}/ready",
        json={"matte_key": matte_key},
        timeout=30,
    ).raise_for_status()


def post_cutout_failed(cutout_id: str, error_msg: str) -> None:
    httpx.post(
        f"{config.api_callback_url}/internal/cutouts/{cutout_id}/failed",
        json={"error_msg": error_msg},
        timeout=30,
    ).raise_for_status()
