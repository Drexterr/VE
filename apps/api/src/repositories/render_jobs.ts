import { pool } from "../db/pool.js";

export type RenderJobRow = {
  id: string;
  project_id: string;
  edl_version_id: string;
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  export_settings: unknown;
  output_key: string | null;
  duration_sec: number | null;
  file_size_bytes: number | null;
  error_msg: string | null;
  // ADR-024 (render lifecycle): progress/stage are best-effort UI feedback, not the source of
  // truth for whether the job succeeded — `status` still owns that. cancel_requested and
  // refunded_at are the two fields that actually gate behavior (worker cooperative-cancellation
  // checks, and the exactly-once refund guard).
  progress: number;
  stage: string | null;
  cancel_requested: boolean;
  refunded_at: string | null;
  created_at: string;
  updated_at: string;
};

const SELECT_COLUMNS = `id, project_id, edl_version_id, status, export_settings, output_key, duration_sec,
  file_size_bytes, error_msg, progress, stage, cancel_requested, refunded_at, created_at, updated_at`;

export async function getRenderJob(id: string): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(`SELECT ${SELECT_COLUMNS} FROM render_jobs WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function markRenderJob(
  id: string,
  update: { status: RenderJobRow["status"]; output_key?: string; duration_sec?: number; file_size_bytes?: number; error_msg?: string; progress?: number },
): Promise<void> {
  await pool.query(
    `UPDATE render_jobs SET status = $1, output_key = COALESCE($2, output_key), duration_sec = COALESCE($3, duration_sec),
     file_size_bytes = COALESCE($4, file_size_bytes), error_msg = $5, progress = COALESCE($6, progress), updated_at = now() WHERE id = $7`,
    [
      update.status,
      update.output_key ?? null,
      update.duration_sec ?? null,
      update.file_size_bytes ?? null,
      update.error_msg ?? null,
      update.progress ?? null,
      id,
    ],
  );
}

/** Worker-side progress feedback — never touches `status`, purely cosmetic for the UI's progress bar. */
export async function updateRenderProgress(id: string, stage: string, progress: number): Promise<void> {
  await pool.query("UPDATE render_jobs SET stage = $1, progress = $2, updated_at = now() WHERE id = $3", [
    stage,
    progress,
    id,
  ]);
}

/**
 * Lightweight poll target for the worker's cooperative-cancellation checks (called between
 * stages, and every couple seconds during the ffmpeg step) — a single-column read, not the full
 * row, since it runs on a tight interval during the longest-running step.
 */
export async function isCancelRequested(id: string): Promise<boolean> {
  const { rows } = await pool.query<{ cancel_requested: boolean }>("SELECT cancel_requested FROM render_jobs WHERE id = $1", [id]);
  return rows[0]?.cancel_requested ?? false;
}

/**
 * `POST /renders/:id/cancel`'s only DB effect — deliberately does NOT flip status or refund
 * credits itself (see DECISIONS.md ADR-024 for why): only the worker, which is the one place
 * that actually knows whether any real work was interrupted, finalizes the cancellation. This
 * just raises the flag, guarded to jobs still in a cancellable state. Returns null if the job
 * doesn't exist or is already in a terminal state (completed/failed/cancelled) — the caller
 * turns that into a 404/409.
 */
export async function requestCancel(id: string): Promise<RenderJobRow | null> {
  const { rows } = await pool.query<RenderJobRow>(
    `UPDATE render_jobs SET cancel_requested = true, updated_at = now()
     WHERE id = $1 AND status IN ('queued', 'processing')
     RETURNING ${SELECT_COLUMNS}`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * Atomically claims the right to finalize a job as cancelled/failed AND refund its credits,
 * exactly once — `refunded_at IS NULL` is the guard. Must be called inside the same transaction
 * as the credit refund itself (services/render/lifecycle.ts), so a crash between "claimed" and
 * "refunded" can't happen silently: either both commit or neither does. Returns null if this
 * job was already finalized (a second cancel-during-cancellation-finalize race, or a stalled
 * BullMQ job re-running the same terminal step twice) — the caller must skip the refund.
 */
export async function claimForRefund(
  executor: Pick<import("pg").PoolClient, "query">,
  id: string,
  status: "cancelled" | "failed",
  errorMsg: string | null,
): Promise<RenderJobRow | null> {
  const { rows } = await executor.query<RenderJobRow>(
    `UPDATE render_jobs SET status = $1, error_msg = $2, refunded_at = now(), updated_at = now()
     WHERE id = $3 AND refunded_at IS NULL
     RETURNING ${SELECT_COLUMNS}`,
    [status, errorMsg, id],
  );
  return rows[0] ?? null;
}

/**
 * `POST /renders/:id/retry`'s guard — only a job that actually reached a final, refunded
 * failure can be retried (a `cancelled` job was a deliberate stop, not an error, so retrying it
 * goes through the normal "render final" button instead, on purpose — see ADR-024). Resets
 * every field a fresh attempt needs a clean slate on. Returns null if the job isn't in `failed`
 * state (already retried by a concurrent request, or was never failed) — the WHERE clause's
 * row-level lock makes this race-safe without a separate SELECT ... FOR UPDATE.
 */
export async function resetForRetry(executor: Pick<import("pg").PoolClient, "query">, id: string): Promise<RenderJobRow | null> {
  const { rows } = await executor.query<RenderJobRow>(
    `UPDATE render_jobs SET status = 'queued', error_msg = NULL, output_key = NULL, duration_sec = NULL,
     file_size_bytes = NULL, progress = 0, stage = NULL, cancel_requested = false, refunded_at = NULL, updated_at = now()
     WHERE id = $1 AND status = 'failed'
     RETURNING ${SELECT_COLUMNS}`,
    [id],
  );
  return rows[0] ?? null;
}
