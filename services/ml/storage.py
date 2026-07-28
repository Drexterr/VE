import boto3

from config import config

_client = boto3.client(
    "s3",
    endpoint_url=config.s3_endpoint,
    aws_access_key_id=config.s3_access_key,
    aws_secret_access_key=config.s3_secret_key,
)


def download_to_file(key: str, dest_path: str) -> None:
    _client.download_file(config.s3_bucket, key, dest_path)


def upload_file(local_path: str, key: str) -> None:
    _client.upload_file(local_path, config.s3_bucket, key)
