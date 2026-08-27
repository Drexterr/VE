import { pool } from "../db/pool.js";

export type MediaRow = {
  id: string;
  project_id: string;
  storage_key: string;
  duration_sec: number | null;
  status: "pending" | "processing" | "ready" | "failed";
  error_msg: string | null;
  proxy_key: string | null;
  thumbnail_key: string | null;
  // P0 preview/proxy pipeline: waveform_peaks lives on media_analysis (it's an ML-sidecar
  // analysis output, like beats/faces — see 000009_media_previews.sql), left-joined in here so
  // the frontend has one place to fetch everything a media item needs for the timeline/preview
  // UI, instead of a second round-trip to fetch analysis separately.
  waveform_peaks: unknown;
  // ADR-021: same reasoning — the manual "track this subject" UI (ClipInspector.tsx) needs to
  // know which face tracks exist for a clip's media to offer them as options, without a second
  // fetch just for that.
  faces: unknown;
};

const SELECT = `
  SELECT m.id, m.project_id, m.storage_key, m.duration_sec, m.status, m.error_msg,
         m.proxy_key, m.thumbnail_key, ma.waveform_peaks, ma.faces
  FROM media m
  LEFT JOIN media_analysis ma ON ma.media_id = m.id
`;

export async function createMedia(projectId: string, storageKey: string, durationSec?: number): Promise<MediaRow> {
  const { rows } = await pool.query<Omit<MediaRow, "waveform_peaks">>(
    `INSERT INTO media (project_id, storage_key, duration_sec)
     VALUES ($1, $2, $3)
     RETURNING id, project_id, storage_key, duration_sec, status, error_msg, proxy_key, thumbnail_key`,
    [projectId, storageKey, durationSec ?? null],
  );
  // A freshly-created media row has no media_analysis row yet (ingest hasn't run) — nothing to
  // LEFT JOIN against, so waveform_peaks/faces are simply null rather than re-querying the
  // SELECT above.
  return { ...rows[0], waveform_peaks: null, faces: null };
}

export async function getMedia(id: string): Promise<MediaRow | null> {
  const { rows } = await pool.query<MediaRow>(`${SELECT} WHERE m.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listMediaForProject(projectId: string): Promise<MediaRow[]> {
  const { rows } = await pool.query<MediaRow>(`${SELECT} WHERE m.project_id = $1 ORDER BY m.created_at`, [projectId]);
  return rows;
}
