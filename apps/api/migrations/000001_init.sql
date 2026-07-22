-- Phase 0 subset of the schema in ARCHITECTURE.md. Tables for later phases (reference_profiles,
-- publish_jobs) are added when those phases start (ROADMAP.md) — no point carrying empty tables.

CREATE TYPE media_status AS ENUM ('pending', 'processing', 'ready', 'failed');
CREATE TYPE render_status AS ENUM ('queued', 'processing', 'completed', 'failed');

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  credits_balance INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  current_edl_version_id UUID, -- FK added after edl_versions exists
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  storage_key TEXT NOT NULL,
  duration_sec FLOAT,
  status media_status NOT NULL DEFAULT 'pending',
  error_msg TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE media_analysis (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_id UUID NOT NULL UNIQUE REFERENCES media(id),
  transcript JSONB,
  scenes JSONB,
  tags JSONB,
  beats JSONB,
  faces JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE edl_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  edl JSONB NOT NULL,
  created_by TEXT NOT NULL CHECK (created_by IN ('agent', 'user')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE projects
  ADD CONSTRAINT fk_projects_current_edl_version
  FOREIGN KEY (current_edl_version_id) REFERENCES edl_versions(id);

CREATE TABLE edl_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  edl_version_id UUID NOT NULL REFERENCES edl_versions(id),
  actor TEXT NOT NULL CHECK (actor IN ('agent', 'user')),
  tool TEXT NOT NULL,
  args JSONB NOT NULL,
  reasoning TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('pacing', 'caption_style', 'transition_pack', 'framing')),
  config JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE render_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  edl_version_id UUID NOT NULL REFERENCES edl_versions(id),
  status render_status NOT NULL DEFAULT 'queued',
  export_settings JSONB NOT NULL,
  output_key TEXT,
  error_msg TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE credits_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  delta INT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('render', 'agent_turn', 'ai_cutout', 'grant')),
  ref_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_media_project_id ON media(project_id);
CREATE INDEX idx_edl_versions_project_id ON edl_versions(project_id);
CREATE INDEX idx_edl_operations_project_id ON edl_operations(project_id);
CREATE INDEX idx_render_jobs_project_id ON render_jobs(project_id);
CREATE INDEX idx_credits_ledger_user_id ON credits_ledger(user_id);
