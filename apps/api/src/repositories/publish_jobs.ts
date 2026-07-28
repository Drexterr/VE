import { pool } from "../db/pool.js";

export type PublishJobRow = {
  id: string;
  render_job_id: string;
  user_id: string;
  status: "container_created" | "processing" | "published" | "failed";
  ig_container_id: string | null;
  ig_media_id: string | null;
  caption: string | null;
  error_msg: string | null;
  created_at: string;
  updated_at: string;
};

const COLUMNS = "id, render_job_id, user_id, status, ig_container_id, ig_media_id, caption, error_msg, created_at, updated_at";

export async function createPublishJob(params: {
  renderJobId: string;
  userId: string;
  igContainerId: string;
  caption?: string;
}): Promise<PublishJobRow> {
  const { rows } = await pool.query<PublishJobRow>(
    `INSERT INTO publish_jobs (render_job_id, user_id, ig_container_id, caption)
     VALUES ($1, $2, $3, $4)
     RETURNING ${COLUMNS}`,
    [params.renderJobId, params.userId, params.igContainerId, params.caption ?? null],
  );
  return rows[0];
}

export async function getPublishJob(id: string): Promise<PublishJobRow | null> {
  const { rows } = await pool.query<PublishJobRow>(`SELECT ${COLUMNS} FROM publish_jobs WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function markPublishJob(
  id: string,
  update: { status: PublishJobRow["status"]; ig_media_id?: string; error_msg?: string },
): Promise<void> {
  await pool.query(
    "UPDATE publish_jobs SET status = $1, ig_media_id = COALESCE($2, ig_media_id), error_msg = $3, updated_at = now() WHERE id = $4",
    [update.status, update.ig_media_id ?? null, update.error_msg ?? null, id],
  );
}

// SRD §9: 100 API-published posts per rolling 24h window, counted per account (here: per user,
// since one user has at most one instagram_connections row).
export async function countPublishedInLast24h(userId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    "SELECT COUNT(*) FROM publish_jobs WHERE user_id = $1 AND status = 'published' AND created_at > now() - interval '24 hours'",
    [userId],
  );
  return Number(rows[0].count);
}
