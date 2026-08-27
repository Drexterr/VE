import os

from dotenv import load_dotenv

load_dotenv()


def _required(name: str, default: str | None = None) -> str:
    value = os.environ.get(name, default)
    if value is None:
        raise RuntimeError(f"missing required env var: {name}")
    return value


class Config:
    port: int = int(os.environ.get("ML_PORT", "8000"))
    redis_url: str = _required("ML_REDIS_URL", "redis://localhost:6379")
    api_callback_url: str = _required("ML_API_CALLBACK_URL", "http://localhost:4000")
    # Attached as X-Internal-Token on every callback to the API (ADR-017) — must match the API's
    # INTERNAL_API_TOKEN or the callback is rejected with 401.
    internal_api_token: str = _required("INTERNAL_API_TOKEN", "dev-only-insecure-internal-token")
    s3_endpoint: str = _required("S3_ENDPOINT", "http://localhost:9000")
    s3_access_key: str = _required("S3_ACCESS_KEY", "minioadmin")
    s3_secret_key: str = _required("S3_SECRET_KEY", "minioadmin")
    s3_bucket: str = _required("S3_BUCKET", "reels-editor-media")


config = Config()
