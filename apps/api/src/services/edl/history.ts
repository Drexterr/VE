import type { EDL } from "@reels/edl-schema";
import { toJsonb } from "../../db/json.js";
import { pool } from "../../db/pool.js";
import { getEDLVersionForProject, listEDLVersions, type EDLVersionSummary } from "../../repositories/edl.js";

export class VersionNotFoundError extends Error {}

export function getHistory(projectId: string): Promise<EDLVersionSummary[]> {
  return listEDLVersions(projectId);
}

/**
 * FR-10: revert is a pointer change, not a new mutation — the target version already exists,
 * immutable, and stays exactly as it was (ARCHITECTURE.md's "The EDL"). Still logged to
 * edl_operations for the same transparency reason every other change is (ADR-005): the user
 * should be able to see that a revert happened and to what, not just infer it from the pointer
 * silently jumping backward.
 */
export async function revertToVersion(projectId: string, versionId: string): Promise<EDL> {
  const version = await getEDLVersionForProject(projectId, versionId);
  if (!version) throw new VersionNotFoundError(`edl_version not found for this project: ${versionId}`);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE projects SET current_edl_version_id = $1, updated_at = now() WHERE id = $2", [
      versionId,
      projectId,
    ]);
    await client.query(
      `INSERT INTO edl_operations (project_id, edl_version_id, actor, tool, args, reasoning)
       VALUES ($1, $2, 'user', 'revert', $3, $4)`,
      [projectId, versionId, toJsonb({ to_version_id: versionId }), "reverted to a prior version"],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return version.edl;
}
