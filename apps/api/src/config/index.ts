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
  // Phase 3 / ADR-002: same interface-injection pattern as STUB_AGENT — a deterministic stand-in
  // for the official-platform-metadata resolution step, since most dev/CI environments won't
  // have real Instagram Graph API credentials.
  stubReferenceClient: process.env.STUB_REFERENCE_CLIENT === "true",
  // Only meaningful when stubReferenceClient is true — an http(s) URL the ML sidecar can fetch,
  // standing in for "the official media URL a real platform API would have resolved."
  stubReferenceMediaUrl: process.env.STUB_REFERENCE_MEDIA_URL ?? "",
  instagramOEmbedAccessToken: process.env.INSTAGRAM_OEMBED_ACCESS_TOKEN ?? "",
  // Phase 4 (SRD §9) — same interface-injection pattern as STUB_AGENT/STUB_REFERENCE_CLIENT.
  // Real publishing needs a Meta Developer App that's cleared App Review, which this project
  // doesn't have (see ROADMAP.md Phase 4 / DECISIONS.md ADR-003's addendum).
  stubInstagramClient: process.env.STUB_INSTAGRAM_CLIENT === "true",
  metaAppId: process.env.META_APP_ID ?? "",
  metaAppSecret: process.env.META_APP_SECRET ?? "",
  metaOAuthRedirectUri: process.env.META_OAUTH_REDIRECT_URI ?? "http://localhost:4000/auth/instagram/callback",
  webAppUrl: process.env.WEB_APP_URL ?? "http://localhost:3000",
  // Auth (P0 production blocker — previously every route trusted a client-supplied user_id/
  // project_id with zero verification, see DECISIONS.md ADR-017). No insecure fallback in
  // production: a real deployment must set a real secret, not silently run with a guessable
  // dev default.
  jwtSecret: required("JWT_SECRET", process.env.NODE_ENV === "production" ? undefined : "dev-only-insecure-secret"),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "7d",
  // Short-lived signing key for the Instagram OAuth `state` param (services/publish/connect.ts)
  // — separate purpose from jwtSecret so a leaked OAuth state token can't be replayed as a
  // session token, and vice versa.
  oauthStateSecret: required(
    "OAUTH_STATE_SECRET",
    process.env.NODE_ENV === "production" ? undefined : "dev-only-insecure-oauth-state-secret",
  ),
  // Shared secret the ML sidecar (services/ml) attaches to its callback requests (media
  // analysis, AI-cutout ready/failed) so those internal endpoints can't be hit by an arbitrary
  // caller to inject fake analysis data or falsely mark a user's media/cutout failed.
  internalApiToken: required("INTERNAL_API_TOKEN", process.env.NODE_ENV === "production" ? undefined : "dev-only-insecure-internal-token"),
};
