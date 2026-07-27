import type { PoolClient } from "pg";

// ADR-008: credits are checked and debited server-side, inside the same transaction as the
// operation they pay for — never trust a client-supplied balance or estimate.
//
// Pricing is a placeholder. SRD §12 open question 2 ("what's the acceptable cost-per-edit") is
// unresolved — these constants exist so the enforcement mechanism is real before the numbers are.
export const RENDER_COST_CREDITS = 10;
export const PREVIEW_RENDER_COST_CREDITS = 2; // Phase 1 — cheaper, lower-res render_preview()
export const AGENT_TURN_COST_CREDITS = 1; // Phase 1
export const AI_CUTOUT_COST_CREDITS = 5; // Phase 2, ADR-009 — always separate from a render's base cost

export type CreditReason = "render" | "agent_turn" | "ai_cutout" | "grant";

export class InsufficientCreditsError extends Error {}

/**
 * Locks the user's balance row (`FOR UPDATE`), checks it, debits it, and writes the ledger
 * entry — all as part of the caller's transaction. `executor` must already be inside a `BEGIN`;
 * this function does not manage the transaction itself, so callers can include the debit
 * atomically with whatever it's paying for (e.g. render_jobs creation).
 */
export async function debitCredits(
  executor: Pick<PoolClient, "query">,
  userId: string,
  amount: number,
  reason: CreditReason,
  refId?: string,
): Promise<void> {
  const { rows } = await executor.query<{ credits_balance: number }>(
    "SELECT credits_balance FROM users WHERE id = $1 FOR UPDATE",
    [userId],
  );
  if (!rows[0]) throw new Error(`user not found: ${userId}`);
  if (rows[0].credits_balance < amount) {
    throw new InsufficientCreditsError(`insufficient credits: have ${rows[0].credits_balance}, need ${amount}`);
  }
  await executor.query("UPDATE users SET credits_balance = credits_balance - $1, updated_at = now() WHERE id = $2", [
    amount,
    userId,
  ]);
  await executor.query("INSERT INTO credits_ledger (user_id, delta, reason, ref_id) VALUES ($1, $2, $3, $4)", [
    userId,
    -amount,
    reason,
    refId ?? null,
  ]);
}
