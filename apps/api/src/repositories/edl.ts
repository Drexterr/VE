import { pool } from "../db/pool.js";
import { toJsonb } from "../db/json.js";
import type { EDL } from "@reels/edl-schema";

export type EDLVersionRow = { id: string; project_id: string; edl: EDL; created_by: "agent" | "user" | "mcp" };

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

export type EDLVersionSummary = { id: string; created_by: "agent" | "user" | "mcp"; created_at: string };

// FR-10 (undo/redo): every version is already immutable and append-only (ADR-001/005) — history
// is just listing them, and reverting is just repointing current_edl_version_id, per
// ARCHITECTURE.md's "The EDL" section.
export async function listEDLVersions(projectId: string): Promise<EDLVersionSummary[]> {
  const { rows } = await pool.query<EDLVersionSummary>(
    "SELECT id, created_by, created_at FROM edl_versions WHERE project_id = $1 ORDER BY created_at",
    [projectId],
  );
  return rows;
}

/** Scoped to a project so one project's version id can't be used to peek/revert into another's. */
export async function getEDLVersionForProject(projectId: string, versionId: string): Promise<EDLVersionRow | null> {
  const { rows } = await pool.query<EDLVersionRow>(
    "SELECT id, project_id, edl, created_by FROM edl_versions WHERE id = $1 AND project_id = $2",
    [versionId, projectId],
  );
  return rows[0] ?? null;
}

export type OperationLogEntry = {
  actor: "agent" | "user" | "mcp";
  tool: string;
  args: unknown;
  reasoning: string | null;
  created_at: string;
};

// FR-11: follow-up refinement ("make the intro faster") needs the agent to know what it (or the
// user) already did and why, not just the resulting EDL state — the EDL alone doesn't say which
// clip is "the intro" or why a cut landed where it did. Most-recent-first, capped by the caller.
export async function listRecentOperations(projectId: string, limit: number): Promise<OperationLogEntry[]> {
  const { rows } = await pool.query<OperationLogEntry>(
    `SELECT actor, tool, args, reasoning, created_at
     FROM edl_operations
     WHERE project_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [projectId, limit],
  );
  return rows;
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
  actor: "agent" | "user" | "mcp";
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
