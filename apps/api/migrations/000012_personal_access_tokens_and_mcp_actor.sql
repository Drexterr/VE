-- Migration 000012: Personal Access Tokens & MCP actor attribution
-- Adds 'mcp' as an allowable created_by / actor value to edl_versions and edl_operations.
-- Adds personal_access_tokens table for local MCP client authentication.

ALTER TABLE edl_versions DROP CONSTRAINT IF EXISTS edl_versions_created_by_check;
ALTER TABLE edl_versions ADD CONSTRAINT edl_versions_created_by_check
  CHECK (created_by IN ('agent', 'user', 'mcp'));

ALTER TABLE edl_operations DROP CONSTRAINT IF EXISTS edl_operations_actor_check;
ALTER TABLE edl_operations ADD CONSTRAINT edl_operations_actor_check
  CHECK (actor IN ('agent', 'user', 'mcp'));

CREATE TABLE IF NOT EXISTS personal_access_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_pat_token_hash ON personal_access_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_pat_user_id ON personal_access_tokens(user_id);
