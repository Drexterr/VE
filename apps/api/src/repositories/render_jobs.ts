import { pool } from "../db/pool.js";

export type RenderJobRow = {
  id: string;
  project_id: string;
  edl_version_id: string;
  status: "queued" | "processing" | "completed" | "failed";
  export_settings: unknown;
  output_key: string | null;
  error_msg: string | null;
};

export async function createRenderJob(projectId: string, edlVersionId: string, exportSettings: unknown): Promise<RenderJobRow> {
  const { rows } = await pool.query<RenderJobRow>(
    `INSERT INTO render_jobs (project_id, edl_version_id, export_settings)
     VALUES ($1, $2, $3)
     RETURNING id, project_id, edl_version_id, status, export_settings, output_key, error_msg`,
    [projectId, edlVersionId, exportSettings],
  );
  return rows[0];
}

export async function getRenderJob(id: string): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(
    "SELECT id, project_id, edl_version_id, status, export_settings, output_key, error_msg FROM render_jobs WHERE id = $1",
    [id],
  );
  return rows[0] ?? null;
}

export async function markRenderJob(
  id: string,
  update: { status: RenderJobRow["status"]; output_key?: string; error_msg?: string },
): Promise<void> {
  await pool.query(
    "UPDATE render_jobs SET status = $1, output_key = COALESCE($2, output_key), error_msg = $3, updated_at = now() WHERE id = $4",
    [update.status, update.output_key ?? null, update.error_msg ?? null, id],
  );
}
