// Pulled out of render-worker.ts (same reasoning as render-worker-media.ts's extraction) so
// the "was this the last BullMQ attempt" decision has a fast, DB-free regression test — the
// worker's catch block uses this to decide whether to write a terminal `failed` status (and
// refund credits) or silently let BullMQ retry.
export function isFinalAttempt(attemptsMade: number, maxAttempts: number | undefined): boolean {
  return attemptsMade >= (maxAttempts ?? 1);
}
