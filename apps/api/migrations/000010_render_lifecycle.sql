-- Render lifecycle (P1 review item): cancellation, progress reporting, and safe retries.
-- ADR-023's neighbor: render_jobs previously had no way to signal "stop", no visibility into
-- how far along a render was, and BullMQ retries (about to be configured) needed columns to
-- track exactly-once refunding so a retried/cancelled job can never double-refund.
--
-- ALTER TYPE ... ADD VALUE must run before anything in the same migration run references the
-- new value — this migration's own ADD COLUMN statements below don't touch 'cancelled' at all,
-- so they're safe to run in the same transaction (migrate.ts wraps each file in one BEGIN/COMMIT).
ALTER TYPE render_status ADD VALUE 'cancelled';

ALTER TABLE render_jobs
  ADD COLUMN progress INT NOT NULL DEFAULT 0,
  ADD COLUMN stage TEXT,
  ADD COLUMN cancel_requested BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN refunded_at TIMESTAMPTZ;
