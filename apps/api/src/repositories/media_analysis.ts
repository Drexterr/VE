import { pool } from "../db/pool.js";
import { toJsonb } from "../db/json.js";

export type MediaAnalysisRow = {
  media_id: string;
  transcript: unknown;
  scenes: unknown;
  tags: unknown;
  beats: unknown;
  faces: unknown;
  waveform_peaks: unknown;
};

export async function getMediaAnalysis(mediaId: string): Promise<MediaAnalysisRow | null> {
  const { rows } = await pool.query<MediaAnalysisRow>(
    "SELECT media_id, transcript, scenes, tags, beats, faces, waveform_peaks FROM media_analysis WHERE media_id = $1",
    [mediaId],
  );
  return rows[0] ?? null;
}

export type MediaAnalysisInput = {
  media_id: string;
  transcript?: unknown;
  scenes?: unknown;
  tags?: unknown;
  beats?: unknown;
  faces?: unknown;
  duration_sec?: number;
  // P0 preview/proxy pipeline: waveform_peaks is an analysis output (same shape as beats/faces
  // — jsonb, ML-sidecar-produced); proxy_key/thumbnail_key are media-level artifacts (like
  // storage_key) so they're written onto the `media` row below, not `media_analysis`.
  waveform_peaks?: unknown;
  proxy_key?: string | null;
  thumbnail_key?: string | null;
};

export async function saveMediaAnalysis(input: MediaAnalysisInput): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO media_analysis (media_id, transcript, scenes, tags, beats, faces, waveform_peaks)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (media_id) DO UPDATE SET
         transcript = EXCLUDED.transcript, scenes = EXCLUDED.scenes, tags = EXCLUDED.tags,
         beats = EXCLUDED.beats, faces = EXCLUDED.faces, waveform_peaks = EXCLUDED.waveform_peaks`,
      [
        input.media_id,
        toJsonb(input.transcript),
        toJsonb(input.scenes),
        toJsonb(input.tags),
        toJsonb(input.beats),
        toJsonb(input.faces),
        toJsonb(input.waveform_peaks),
      ],
    );
    // Real bug found while adding image-upload support: media.duration_sec was only ever set
    // from an optimistic client-supplied value at creation time (the browser never actually
    // supplies one), so it stayed NULL for every upload — apply.ts's `media.duration_sec ??
    // targetDuration` fallback was silently always using the *target* duration instead of the
    // real one whenever a media had no detected scenes, which could trim a preset-built clip
    // past the end of the actual source. The ingest pipeline is the one place that knows the
    // real, ffprobe'd duration — write it back here now that analysis has completed.
    await client.query(
      `UPDATE media
       SET status = 'ready', duration_sec = COALESCE($2, duration_sec),
           proxy_key = COALESCE($3, proxy_key), thumbnail_key = COALESCE($4, thumbnail_key),
           updated_at = now()
       WHERE id = $1`,
      [input.media_id, input.duration_sec ?? null, input.proxy_key ?? null, input.thumbnail_key ?? null],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function markMediaFailed(mediaId: string, errorMsg: string): Promise<void> {
  await pool.query("UPDATE media SET status = 'failed', error_msg = $1, updated_at = now() WHERE id = $2", [errorMsg, mediaId]);
}
