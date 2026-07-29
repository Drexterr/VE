-- Export polish: file size is the other half of "what am I about to download" (alongside
-- duration_sec from 000006) that the UI can't show without a real number from the actual
-- encoded output.
ALTER TABLE render_jobs ADD COLUMN file_size_bytes BIGINT;
