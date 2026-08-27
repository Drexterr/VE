import { pool } from "../db/pool.js";

export type PersonalAccessTokenRow = {
  id: string;
  user_id: string;
  token_hash: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
};

export type PersonalAccessTokenSummary = {
  id: string;
  user_id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
};

const SUMMARY_COLUMNS = "id, user_id, label, created_at, last_used_at, expires_at, revoked_at";

export async function insertPersonalAccessToken(params: {
  userId: string;
  tokenHash: string;
  label: string;
  expiresAt?: Date | null;
}): Promise<PersonalAccessTokenSummary> {
  const { rows } = await pool.query<PersonalAccessTokenSummary>(
    `INSERT INTO personal_access_tokens (user_id, token_hash, label, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING ${SUMMARY_COLUMNS}`,
    [params.userId, params.tokenHash, params.label, params.expiresAt ?? null],
  );
  return rows[0];
}

export async function findValidPersonalAccessTokenByHash(tokenHash: string): Promise<PersonalAccessTokenRow | null> {
  const { rows } = await pool.query<PersonalAccessTokenRow>(
    `SELECT id, user_id, token_hash, label, created_at, last_used_at, expires_at, revoked_at
     FROM personal_access_tokens
     WHERE token_hash = $1
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > now())`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function touchPersonalAccessToken(id: string): Promise<void> {
  await pool.query("UPDATE personal_access_tokens SET last_used_at = now() WHERE id = $1", [id]);
}

export async function listPersonalAccessTokensForUser(userId: string): Promise<PersonalAccessTokenSummary[]> {
  const { rows } = await pool.query<PersonalAccessTokenSummary>(
    `SELECT ${SUMMARY_COLUMNS}
     FROM personal_access_tokens
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  );
  return rows;
}

export async function revokePersonalAccessTokenForUser(userId: string, id: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    "UPDATE personal_access_tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
    [id, userId],
  );
  return (rowCount ?? 0) > 0;
}
