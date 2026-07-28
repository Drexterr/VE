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
  // NFR-6 / ADR-007: a render worker process can run more than one ffmpeg encode concurrently
  // (BullMQ's per-worker concurrency), independent of *how many worker processes* are deployed —
  // both dials exist because a single process handling more jobs is cheaper than spinning up a
  // whole new process per unit of extra throughput, up to the point CPU contention makes it not
  // worth it. Default of 2 chosen empirically via scripts/load-test-renders.ts — see its findings.
  renderWorkerConcurrency: Number(process.env.RENDER_WORKER_CONCURRENCY ?? 2),
};
