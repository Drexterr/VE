import httpx

from config import config


def post_analysis(media_id: str, transcript, scenes, tags, beats, faces) -> None:
    httpx.post(
        f"{config.api_callback_url}/media/{media_id}/analysis",
        json={"transcript": transcript, "scenes": scenes, "tags": tags, "beats": beats, "faces": faces},
        timeout=30,
    ).raise_for_status()


def post_failure(media_id: str, error_msg: str) -> None:
    httpx.post(
        f"{config.api_callback_url}/media/{media_id}/failed",
        json={"error_msg": error_msg},
        timeout=30,
    ).raise_for_status()
