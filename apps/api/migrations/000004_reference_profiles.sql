-- Phase 3 / ADR-002: structure only, never the reference's actual frames or audio. No column
-- here could ever hold source media even if someone tried — there isn't one.

CREATE TYPE reference_profile_status AS ENUM ('pending', 'ready', 'failed');

CREATE TABLE reference_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  source_url TEXT NOT NULL,
  platform TEXT,
  status reference_profile_status NOT NULL DEFAULT 'pending',
  structural_profile JSONB,
  error_msg TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_reference_profiles_project_id ON reference_profiles(project_id);
