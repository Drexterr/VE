import { S3Client, DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { config } from "../config/index.js";

// ADR-pattern (see ARCHITECTURE.md / Ode's ADR-008 precedent this project follows): clients
// upload directly to storage via a pre-signed URL. The API never proxies media bytes.
const client = new S3Client({
  endpoint: config.s3.endpoint,
  region: "auto",
  credentials: { accessKeyId: config.s3.accessKey, secretAccessKey: config.s3.secretKey },
  forcePathStyle: true, // required for MinIO/R2 S3-compatible endpoints
});

export async function presignUpload(projectId: string, filename: string): Promise<{ uploadUrl: string; key: string }> {
  const key = `${projectId}/${randomUUID()}-${filename}`;
  const command = new PutObjectCommand({ Bucket: config.s3.bucket, Key: key });
  const uploadUrl = await getSignedUrl(client, command, { expiresIn: 900 });
  return { uploadUrl, key };
}

export async function presignDownload(key: string): Promise<string> {
  const command = new GetObjectCommand({ Bucket: config.s3.bucket, Key: key });
  return getSignedUrl(client, command, { expiresIn: 900 });
}

export async function deleteObject(key: string): Promise<void> {
  await client.send(new DeleteObjectCommand({ Bucket: config.s3.bucket, Key: key }));
}

export async function downloadToFile(key: string, destPath: string): Promise<void> {
  const { Body } = await client.send(new GetObjectCommand({ Bucket: config.s3.bucket, Key: key }));
  if (!Body) throw new Error(`empty object body for key: ${key}`);
  await pipeline(Body as NodeJS.ReadableStream, createWriteStream(destPath));
}

export async function uploadFile(key: string, localPath: string): Promise<void> {
  const { createReadStream } = await import("node:fs");
  await client.send(new PutObjectCommand({ Bucket: config.s3.bucket, Key: key, Body: createReadStream(localPath) }));
}
