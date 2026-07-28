import type { PoolClient } from "pg";
import { pool } from "../db/pool.js";

export type AiCutoutRow = {
  id: string;
  project_id: string;
  clip_id: string;
  media_id: string;
  status: "pending" | "ready" | "failed";
  matte_key: string | null;
  error_msg: string | null;
  created_at: string;
  updated_at: string;
};

/** Runs inside the caller's transaction (services/ai-cutout/request.ts debits credits alongside this). */
export async function createPendingCutout(
  executor: Pick<PoolClient, "query">,
  params: { projectId: string; clipId: string; mediaId: string },
): Promise<AiCutoutRow> {
  const { rows } = await executor.query<AiCutoutRow>(
    `INSERT INTO ai_cutouts (project_id, clip_id, media_id)
     VALUES ($1, $2, $3)
     RETURNING id, project_id, clip_id, media_id, status, matte_key, error_msg, created_at, updated_at`,
    [params.projectId, params.clipId, params.mediaId],
  );
  return rows[0];
}

/** Latest cutout request for a clip (a clip can be re-cutout, e.g. after adjusting in/out points). */
export async function getLatestCutoutForClip(clipId: string): Promise<AiCutoutRow | null> {
  const { rows } = await pool.query<AiCutoutRow>(
    "SELECT id, project_id, clip_id, media_id, status, matte_key, error_msg, created_at, updated_at FROM ai_cutouts WHERE clip_id = $1 ORDER BY created_at DESC LIMIT 1",
    [clipId],
  );
  return rows[0] ?? null;
}

export async function markCutoutReady(id: string, matteKey: string): Promise<void> {
  await pool.query("UPDATE ai_cutouts SET status = 'ready', matte_key = $1, updated_at = now() WHERE id = $2", [
    matteKey,
    id,
  ]);
}

export async function markCutoutFailed(id: string, errorMsg: string): Promise<void> {
  await pool.query("UPDATE ai_cutouts SET status = 'failed', error_msg = $1, updated_at = now() WHERE id = $2", [
    errorMsg,
    id,
  ]);
}
