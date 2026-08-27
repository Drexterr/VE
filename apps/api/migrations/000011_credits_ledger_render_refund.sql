-- Found live while testing 000010's finalizeRenderJob: credits.ts's refundCredits() writes
-- reason='render_refund', but credits_ledger's original CHECK constraint (000001_init.sql) only
-- allowed the four debit reasons ('render', 'agent_turn', 'ai_cutout', 'grant') — every refund
-- failed closed at the DB layer with "violates check constraint credits_ledger_reason_check".
-- Caught by lifecycle.test.ts, not a theoretical gap.
ALTER TABLE credits_ledger DROP CONSTRAINT credits_ledger_reason_check;
ALTER TABLE credits_ledger ADD CONSTRAINT credits_ledger_reason_check
  CHECK (reason IN ('render', 'agent_turn', 'ai_cutout', 'grant', 'render_refund'));
