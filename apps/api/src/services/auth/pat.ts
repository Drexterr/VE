import crypto from "node:crypto";
import {
  findValidPersonalAccessTokenByHash,
  insertPersonalAccessToken,
  listPersonalAccessTokensForUser,
  revokePersonalAccessTokenForUser,
  touchPersonalAccessToken,
  type PersonalAccessTokenSummary,
} from "../../repositories/personal_access_tokens.js";

export class InvalidTokenError extends Error {}

/** Computes a cryptographically secure SHA-256 hash of the raw token string. */
export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export type CreatedPATResult = {
  token: string;
  pat: PersonalAccessTokenSummary;
};

/**
 * Creates a new personal access token (PAT) for local MCP client authentication.
 * Generates a cryptographically random secret with `pat_` prefix, stores its SHA-256 hash in
 * the database, and returns the raw token string ONCE. The raw token cannot be recovered later.
 */
export async function createPAT(params: {
  userId: string;
  label: string;
  expiresInDays?: number;
}): Promise<CreatedPATResult> {
  const randomBytes = crypto.randomBytes(32).toString("base64url");
  const rawToken = `pat_${randomBytes}`;
  const tokenHash = hashToken(rawToken);

  let expiresAt: Date | null = null;
  if (params.expiresInDays && params.expiresInDays > 0) {
    expiresAt = new Date(Date.now() + params.expiresInDays * 24 * 60 * 60 * 1000);
  }

  const pat = await insertPersonalAccessToken({
    userId: params.userId,
    tokenHash,
    label: params.label,
    expiresAt,
  });

  return { token: rawToken, pat };
}

/**
 * Verifies a PAT string against the database.
 * Returns the owning userId if valid, active, not revoked, and not expired; otherwise throws InvalidTokenError.
 */
export async function verifyPAT(rawToken: string): Promise<string> {
  const tokenHash = hashToken(rawToken);
  const row = await findValidPersonalAccessTokenByHash(tokenHash);
  if (!row) {
    throw new InvalidTokenError("invalid, revoked, or expired personal access token");
  }

  // Update last_used_at without awaiting / blocking the request critical path
  touchPersonalAccessToken(row.id).catch((err) => {
    console.error("Failed to touch PAT last_used_at:", err);
  });

  return row.user_id;
}

export async function listPATs(userId: string): Promise<PersonalAccessTokenSummary[]> {
  return listPersonalAccessTokensForUser(userId);
}

export async function revokePAT(userId: string, patId: string): Promise<boolean> {
  return revokePersonalAccessTokenForUser(userId, patId);
}
