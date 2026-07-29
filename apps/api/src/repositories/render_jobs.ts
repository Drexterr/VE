import { pool } from "../db/pool.js";

export type RenderJobRow = {
  id: string;
  project_id: string;
  edl_version_id: string;
  status: "queued" | "processing" | "completed" | "failed";
  export_settings: unknown;
  output_key: string | null;
  duration_sec: number | null;
  file_size_bytes: number | null;
  error_msg: string | null;
  created_at: string;
  updated_at: string;
};

export async function getRenderJob(id: string): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(
    "SELECT id, project_id, edl_version_id, status, export_settings, output_key, duration_sec, file_size_bytes, error_msg, created_at, updated_at FROM render_jobs WHERE id = $1",
    [id],
  );
  return rows[0] ?? null;
}

export async function markRenderJob(
  id: string,
  update: { status: RenderJobRow["status"]; output_key?: string; duration_sec?: number; file_size_bytes?: number; error_msg?: string },
): Promise<void> {
  await pool.query(
    `UPDATE render_jobs SET status = $1, output_key = COALESCE($2, output_key), duration_sec = COALESCE($3, duration_sec),
     file_size_bytes = COALESCE($4, file_size_bytes), error_msg = $5, updated_at = now() WHERE id = $6`,
    [update.status, update.output_key ?? null, update.duration_sec ?? null, update.file_size_bytes ?? null, update.error_msg ?? null, id],
  );
}
