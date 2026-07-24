import { pool } from "../db/pool.js";
import { toJsonb } from "../db/json.js";

export type MediaAnalysisRow = {
  media_id: string;
  transcript: unknown;
  scenes: unknown;
  tags: unknown;
  beats: unknown;
  faces: unknown;
};

export async function getMediaAnalysis(mediaId: string): Promise<MediaAnalysisRow | null> {
  const { rows } = await pool.query<MediaAnalysisRow>(
    "SELECT media_id, transcript, scenes, tags, beats, faces FROM media_analysis WHERE media_id = $1",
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
};

export async function saveMediaAnalysis(input: MediaAnalysisInput): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO media_analysis (media_id, transcript, scenes, tags, beats, faces)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (media_id) DO UPDATE SET
         transcript = EXCLUDED.transcript, scenes = EXCLUDED.scenes, tags = EXCLUDED.tags,
         beats = EXCLUDED.beats, faces = EXCLUDED.faces`,
      [
        input.media_id,
        toJsonb(input.transcript),
        toJsonb(input.scenes),
        toJsonb(input.tags),
        toJsonb(input.beats),
        toJsonb(input.faces),
      ],
    );
    await client.query("UPDATE media SET status = 'ready', updated_at = now() WHERE id = $1", [input.media_id]);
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
