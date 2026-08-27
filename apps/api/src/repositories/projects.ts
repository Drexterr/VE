import { pool } from "../db/pool.js";

export type ProjectRow = {
  id: string;
  user_id: string;
  name: string;
  current_edl_version_id: string | null;
};

export async function createProject(userId: string, name: string): Promise<ProjectRow> {
  const { rows } = await pool.query<ProjectRow>(
    "INSERT INTO projects (user_id, name) VALUES ($1, $2) RETURNING id, user_id, name, current_edl_version_id",
    [userId, name],
  );
  return rows[0];
}

export async function getProject(id: string): Promise<ProjectRow | null> {
  const { rows } = await pool.query<ProjectRow>(
    "SELECT id, user_id, name, current_edl_version_id FROM projects WHERE id = $1",
    [id],
  );
  return rows[0] ?? null;
}

export async function listProjects(userId: string): Promise<ProjectRow[]> {
  const { rows } = await pool.query<ProjectRow>(
    "SELECT id, user_id, name, current_edl_version_id FROM projects WHERE user_id = $1 ORDER BY updated_at DESC",
    [userId],
  );
  return rows;
}

export async function setCurrentEdlVersion(projectId: string, edlVersionId: string): Promise<void> {
  await pool.query("UPDATE projects SET current_edl_version_id = $1, updated_at = now() WHERE id = $2", [
    edlVersionId,
    projectId,
  ]);
}
