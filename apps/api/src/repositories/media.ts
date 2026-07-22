import { pool } from "../db/pool.js";

export type MediaRow = {
  id: string;
  project_id: string;
  storage_key: string;
  duration_sec: number | null;
  status: "pending" | "processing" | "ready" | "failed";
  error_msg: string | null;
};

export async function createMedia(projectId: string, storageKey: string, durationSec?: number): Promise<MediaRow> {
  const { rows } = await pool.query<MediaRow>(
    `INSERT INTO media (project_id, storage_key, duration_sec)
     VALUES ($1, $2, $3)
     RETURNING id, project_id, storage_key, duration_sec, status, error_msg`,
    [projectId, storageKey, durationSec ?? null],
  );
  return rows[0];
}

export async function getMedia(id: string): Promise<MediaRow | null> {
  const { rows } = await pool.query<MediaRow>(
    "SELECT id, project_id, storage_key, duration_sec, status, error_msg FROM media WHERE id = $1",
    [id],
  );
  return rows[0] ?? null;
}

export async function listMediaForProject(projectId: string): Promise<MediaRow[]> {
  const { rows } = await pool.query<MediaRow>(
    "SELECT id, project_id, storage_key, duration_sec, status, error_msg FROM media WHERE project_id = $1 ORDER BY created_at",
    [projectId],
  );
  return rows;
}
