-- SRD §9: publishing needs to validate the rendered output's actual duration against Reels
-- limits before attempting a container create — render_jobs never captured this (duration_ms
-- elsewhere is render *latency*, a different thing entirely).
ALTER TABLE render_jobs ADD COLUMN duration_sec FLOAT;
