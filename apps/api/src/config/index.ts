import "dotenv/config";

// ADR-010 / router-owns-DI pattern (see ARCHITECTURE.md): config is loaded once here and passed
// into constructors — services/repositories never call process.env directly.
function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`missing required env var: ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required("DATABASE_URL", "postgres://reels:reels@localhost:55432/reels_editor"),
  redisUrl: required("REDIS_URL", "redis://localhost:6379"),
  s3: {
    endpoint: required("S3_ENDPOINT", "http://localhost:9000"),
    accessKey: required("S3_ACCESS_KEY", "minioadmin"),
    secretKey: required("S3_SECRET_KEY", "minioadmin"),
    bucket: required("S3_BUCKET", "reels-editor-media"),
  },
  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? "",
  stubAgent: process.env.STUB_AGENT === "true",
  mlSidecarUrl: required("ML_SIDECAR_URL", "http://localhost:8000"),
};
