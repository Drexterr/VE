-- FR-15 / ADR-009: AI background removal is a separately-tracked, async, credited operation —
-- distinct from apply_chroma_key (a cheap synchronous filter, no table needed). clip_id is a
-- string (matches the EDL's own Clip.id, not a DB foreign key — clips live inside edl_versions'
-- JSONB, not their own rows) so a cutout can be looked up by the clip it belongs to.

CREATE TYPE ai_cutout_status AS ENUM ('pending', 'ready', 'failed');

CREATE TABLE ai_cutouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  clip_id TEXT NOT NULL,
  media_id UUID NOT NULL REFERENCES media(id),
  status ai_cutout_status NOT NULL DEFAULT 'pending',
  matte_key TEXT,
  error_msg TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_ai_cutouts_clip_id ON ai_cutouts(clip_id);
CREATE INDEX idx_ai_cutouts_project_id ON ai_cutouts(project_id);
