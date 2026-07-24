import { pool } from "../db/pool.js";
import { toJsonb } from "../db/json.js";
import type { EDL } from "@reels/edl-schema";

export type EDLVersionRow = { id: string; project_id: string; edl: EDL; created_by: "agent" | "user" };

export async function getCurrentEDL(projectId: string): Promise<EDLVersionRow | null> {
  const { rows } = await pool.query<EDLVersionRow>(
    `SELECT ev.id, ev.project_id, ev.edl, ev.created_by
     FROM edl_versions ev
     JOIN projects p ON p.current_edl_version_id = ev.id
     WHERE p.id = $1`,
    [projectId],
  );
  return rows[0] ?? null;
}

/**
 * Commits a new EDL version + its operation log entry, and repoints the project's current
 * version pointer — all in one transaction. See DECISIONS.md ADR-001/ADR-005: a rejected/invalid
 * operation must never reach this function (validate first), and every accepted operation gets
 * exactly one edl_versions row and one edl_operations row.
 */
export async function commitEDLVersion(params: {
  projectId: string;
  edl: EDL;
  actor: "agent" | "user";
  tool: string;
  args: unknown;
  reasoning?: string;
}): Promise<EDLVersionRow> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<EDLVersionRow>(
      "INSERT INTO edl_versions (project_id, edl, created_by) VALUES ($1, $2, $3) RETURNING id, project_id, edl, created_by",
      [params.projectId, toJsonb(params.edl), params.actor],
    );
    const version = rows[0];
    await client.query(
      `INSERT INTO edl_operations (project_id, edl_version_id, actor, tool, args, reasoning)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [params.projectId, version.id, params.actor, params.tool, toJsonb(params.args), params.reasoning ?? null],
    );
    await client.query("UPDATE projects SET current_edl_version_id = $1, updated_at = now() WHERE id = $2", [
      version.id,
      params.projectId,
    ]);
    await client.query("COMMIT");
    return version;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
