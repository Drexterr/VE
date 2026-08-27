import { applyOperation, emptyEDL, OperationSchema, type EDL, type Operation } from "@reels/edl-schema";
import { commitEDLVersion, getCurrentEDL } from "../../repositories/edl.js";

export class InvalidOperationInputError extends Error {}

export type PerformOperationResult = { edl: EDL; edlVersionId: string };

/**
 * The one legitimate way to change a project's timeline (DECISIONS.md ADR-010) — used by both
 * the manual-edit route and, from Phase 1 on, the agent tool-calling loop. Validates the raw
 * operation input against OperationSchema BEFORE touching the EDL or the database, per ADR-001:
 * an invalid call must never partially apply or get persisted.
 */
export async function performOperation(params: {
  projectId: string;
  actor: "agent" | "user" | "mcp";
  rawOperation: unknown;
  reasoning?: string;
}): Promise<PerformOperationResult> {
  const parsed = OperationSchema.safeParse(params.rawOperation);
  if (!parsed.success) {
    throw new InvalidOperationInputError(parsed.error.message);
  }
  const operation: Operation = parsed.data;

  const current = await getCurrentEDL(params.projectId);
  const currentEDL = current?.edl ?? emptyEDL();

  const nextEDL = applyOperation(currentEDL, operation);

  const version = await commitEDLVersion({
    projectId: params.projectId,
    edl: nextEDL,
    actor: params.actor,
    tool: operation.tool,
    args: operation,
    reasoning: params.reasoning,
  });

  return { edl: version.edl, edlVersionId: version.id };
}
