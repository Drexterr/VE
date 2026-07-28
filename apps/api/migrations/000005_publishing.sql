-- Phase 4 (SRD §9, NFR-5): direct Instagram publishing. Container-based, async — a publish_job
-- goes through container_created -> processing -> published (or failed at any step).
--
-- instagram_connections isn't in ARCHITECTURE.md's original Phase 4 sketch (only publish_jobs
-- was) — a publish flow needs somewhere to keep the long-lived access token and resolved IG
-- Business Account id per user, so this table is a necessary addition, not scope creep.

CREATE TYPE publish_status AS ENUM ('container_created', 'processing', 'published', 'failed');

CREATE TABLE instagram_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id),
  ig_business_account_id TEXT NOT NULL,
  ig_page_id TEXT NOT NULL,
  -- Real deployments must encrypt this column at rest (KMS-backed column encryption or
  -- equivalent) — plaintext here is a dev-environment simplification, flagged so it isn't
  -- mistaken for a considered decision. See ROADMAP.md Phase 4 notes.
  access_token TEXT NOT NULL,
  token_expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE publish_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  render_job_id UUID NOT NULL REFERENCES render_jobs(id),
  user_id UUID NOT NULL REFERENCES users(id),
  status publish_status NOT NULL DEFAULT 'container_created',
  ig_container_id TEXT,
  ig_media_id TEXT,
  caption TEXT,
  error_msg TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_publish_jobs_render_job_id ON publish_jobs(render_job_id);
-- SRD §9: 100 API-published posts per rolling 24h window per account — this index makes that
-- count-published-in-last-24h query (services/publish/rate-limit.ts) cheap.
CREATE INDEX idx_publish_jobs_user_id_created_at ON publish_jobs(user_id, created_at);
