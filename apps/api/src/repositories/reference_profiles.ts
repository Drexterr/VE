import { pool } from "../db/pool.js";
import { toJsonb } from "../db/json.js";

export type ReferenceProfileRow = {
  id: string;
  project_id: string;
  source_url: string;
  platform: string | null;
  status: "pending" | "ready" | "failed";
  structural_profile: unknown;
  error_msg: string | null;
  created_at: string;
  updated_at: string;
};

const COLUMNS = "id, project_id, source_url, platform, status, structural_profile, error_msg, created_at, updated_at";

export async function createPendingReferenceProfile(params: {
  projectId: string;
  sourceUrl: string;
  platform: string | null;
}): Promise<ReferenceProfileRow> {
  const { rows } = await pool.query<ReferenceProfileRow>(
    `INSERT INTO reference_profiles (project_id, source_url, platform) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
    [params.projectId, params.sourceUrl, params.platform],
  );
  return rows[0];
}

export async function markReferenceProfileReady(id: string, structuralProfile: unknown): Promise<ReferenceProfileRow> {
  const { rows } = await pool.query<ReferenceProfileRow>(
    `UPDATE reference_profiles SET status = 'ready', structural_profile = $1, updated_at = now() WHERE id = $2 RETURNING ${COLUMNS}`,
    [toJsonb(structuralProfile), id],
  );
  return rows[0];
}

export async function markReferenceProfileFailed(id: string, errorMsg: string): Promise<ReferenceProfileRow> {
  const { rows } = await pool.query<ReferenceProfileRow>(
    `UPDATE reference_profiles SET status = 'failed', error_msg = $1, updated_at = now() WHERE id = $2 RETURNING ${COLUMNS}`,
    [errorMsg, id],
  );
  return rows[0];
}

export async function getReferenceProfile(id: string): Promise<ReferenceProfileRow | null> {
  const { rows } = await pool.query<ReferenceProfileRow>(`SELECT ${COLUMNS} FROM reference_profiles WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listReferenceProfilesForProject(projectId: string): Promise<ReferenceProfileRow[]> {
  const { rows } = await pool.query<ReferenceProfileRow>(
    `SELECT ${COLUMNS} FROM reference_profiles WHERE project_id = $1 ORDER BY created_at DESC`,
    [projectId],
  );
  return rows;
}
