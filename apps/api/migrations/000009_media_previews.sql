-- P0 preview/proxy pipeline (ROADMAP.md): a low-res proxy video + thumbnail (media-level
-- artifacts, alongside storage_key) and downsampled waveform peaks (an analysis output, same
-- shape as beats/faces) generated once at ingest time so the timeline UI can show something and
-- let a user scrub/preview a clip without a full render through apps/api's FFmpeg compiler.
ALTER TABLE media ADD COLUMN proxy_key TEXT;
ALTER TABLE media ADD COLUMN thumbnail_key TEXT;
ALTER TABLE media_analysis ADD COLUMN waveform_peaks JSONB;
