import type { EDL, Operation } from "@reels/edl-schema";
import { clearToken, getToken } from "./auth";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

// Thrown by request() on any non-2xx response so callers can distinguish "not authenticated /
// session expired" (401) from an ordinary application error (ApiError.status is always set,
// unlike a generic Error from a network failure).
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export type User = { id: string; email: string; credits_balance: number; created_at: string };
export type Project = { id: string; user_id: string; name: string; current_edl_version_id: string | null };
export type Media = {
  id: string;
  project_id: string;
  storage_key: string;
  duration_sec: number | null;
  status: "pending" | "processing" | "ready" | "failed";
  error_msg: string | null;
  // P0 preview/proxy pipeline: presigned URLs (the bucket is private, so the API never hands
  // back raw storage keys — see apps/api's media.ts route), null until ingest has generated
  // them. proxy_url is a low-res, aspect-preserving transcode for fast scrubbing/preview —
  // never the 9:16 render output.
  proxy_url: string | null;
  thumbnail_url: string | null;
  waveform_peaks: number[] | null;
  // ADR-021: detected face tracks (services/ml's faces.py) — lets the timeline UI offer
  // "track this subject" as a real choice instead of a bare track id the user would have no way
  // to identify.
  faces: { track_id: string; frames: { time_sec: number; bbox: [number, number, number, number] }[] }[] | null;
};
export type Preset = { id: string; name: string; category: string; config: Record<string, unknown> };

export type RenderJob = {
  id: string;
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  output_key: string | null;
  export_settings: { preview?: boolean } | null;
  duration_sec: number | null;
  file_size_bytes: number | null;
  duration_ms: number | null;
  error_msg: string | null;
  download_url: string | null;
  // ADR-024: stage-based progress (not true byte/frame-level ffmpeg progress — see DECISIONS.md)
  // and the cancellation flag, so the UI can show "cancelling..." between the click and the
  // worker actually finalizing it.
  progress: number;
  stage: string | null;
  cancel_requested: boolean;
};

export type PublishJob = {
  id: string;
  render_job_id: string;
  status: "container_created" | "processing" | "published" | "failed";
  ig_container_id: string | null;
  ig_media_id: string | null;
  caption: string | null;
  error_msg: string | null;
};

export type AgentEditResult = {
  edl: EDL;
  edlVersionId: string | null;
  operations: { tool: string; args: unknown; reasoning: string | null }[];
  summary: string | null;
};

export type AiCutout = {
  id: string;
  clip_id: string;
  status: "pending" | "ready" | "failed";
  matte_key: string | null;
  error_msg: string | null;
};

export type ReferenceProfile = {
  id: string;
  project_id: string;
  source_url: string;
  platform: string | null;
  status: "pending" | "ready" | "failed";
  structural_profile: unknown;
  error_msg: string | null;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
  if (!res.ok) {
    // A 401 here means the stored token is missing/expired/invalid — the caller (app/page.tsx)
    // treats this as "log the user out," not a generic error banner.
    if (res.status === 401) clearToken();
    throw new ApiError(`${path} -> ${res.status}: ${await res.text()}`, res.status);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const api = {
  signup: (email: string, password: string) =>
    request<{ user: User; token: string }>("/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),

  login: (email: string, password: string) =>
    request<{ user: User; token: string }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),

  me: () => request<User>("/auth/me"),

  // The owning user is always the authenticated caller (apps/api ADR-017) — no user_id passed
  // from the client, unlike the old dev-user-id flow.
  createProject: (name: string) => request<Project>("/projects", { method: "POST", body: JSON.stringify({ name }) }),

  listMedia: (projectId: string) => request<Media[]>(`/media?project_id=${projectId}`),

  presign: (projectId: string, filename: string) =>
    request<{ upload_url: string; media_key: string }>("/media/presign", {
      method: "POST",
      body: JSON.stringify({ project_id: projectId, filename }),
    }),

  createMedia: (projectId: string, mediaKey: string) =>
    request<Media>("/media", { method: "POST", body: JSON.stringify({ project_id: projectId, media_key: mediaKey }) }),

  getMedia: (mediaId: string) => request<Media>(`/media/${mediaId}`),

  listPresets: () => request<Preset[]>("/presets"),

  applyPreset: (projectId: string, presetId: string) =>
    request<{ edlVersionId: string }>(`/presets/${presetId}/apply`, {
      method: "POST",
      body: JSON.stringify({ project_id: projectId }),
    }),

  getEDL: (projectId: string) => request<EDL>(`/projects/${projectId}/edl`),

  applyOperation: (projectId: string, operation: Operation) =>
    request<{ edl: EDL; edlVersionId: string }>(`/projects/${projectId}/edl`, {
      method: "PATCH",
      body: JSON.stringify({ operation }),
    }),

  runAgentEdit: (projectId: string, prompt: string, referenceProfileId?: string) =>
    request<AgentEditResult>(`/projects/${projectId}/edits`, {
      method: "POST",
      body: JSON.stringify({ prompt, reference_profile_id: referenceProfileId }),
    }),

  // Phase 3 / ADR-002: analysis is synchronous (short-form clip, same reasoning as the agent
  // loop not being queued) — this call returns once the structural profile is ready or the
  // request fails closed (no official metadata route for the URL).
  analyzeReference: (projectId: string, url: string) =>
    request<ReferenceProfile>(`/projects/${projectId}/reference-profiles`, { method: "POST", body: JSON.stringify({ url }) }),

  listReferenceProfiles: (projectId: string) => request<ReferenceProfile[]>(`/projects/${projectId}/reference-profiles`),

  createRender: (projectId: string, preview = false) =>
    request<RenderJob>(`/projects/${projectId}/renders`, {
      method: "POST",
      body: JSON.stringify({ export_settings: preview ? { preview: true } : {} }),
    }),

  getRender: (renderId: string) => request<RenderJob>(`/renders/${renderId}`),

  // ADR-024: cancel raises a flag the worker cooperatively checks (a 202 here doesn't mean the
  // job has actually stopped yet — keep polling getRender for the real terminal status). retry
  // is a fresh, separately-credited attempt at a job that already failed — see the route's own
  // comment for why cancelled jobs use "render final" again instead of retry.
  cancelRender: (renderId: string) => request<RenderJob>(`/renders/${renderId}/cancel`, { method: "POST" }),

  retryRender: (renderId: string) => request<RenderJob>(`/renders/${renderId}/retry`, { method: "POST" }),

  getHistory: (projectId: string) =>
    request<{ id: string; created_by: string; created_at: string }[]>(`/projects/${projectId}/edl/history`),

  revert: (projectId: string, edlVersionId: string) =>
    request<{ edl: unknown }>(`/projects/${projectId}/edl/revert`, {
      method: "POST",
      body: JSON.stringify({ edl_version_id: edlVersionId }),
    }),

  async uploadFile(uploadUrl: string, file: File): Promise<void> {
    const res = await fetch(uploadUrl, { method: "PUT", body: file });
    if (!res.ok) throw new Error(`upload failed: ${res.status}`);
  },

  // FR-15 / ADR-009: a dedicated (paid, async) path — not a generic Operation — see
  // apps/api/src/services/ai-cutout/request.ts.
  requestAiCutout: (
    projectId: string,
    clipId: string,
    settings: { background_source: "transparent" | "color" | "media"; background_value?: string },
  ) =>
    request<{ edl: EDL; edlVersionId: string; cutout: AiCutout }>(`/projects/${projectId}/clips/${clipId}/ai-cutout`, {
      method: "POST",
      body: JSON.stringify({ settings, actor: "user" }),
    }),

  getAiCutoutStatus: (projectId: string, clipId: string) =>
    request<AiCutout | null>(`/projects/${projectId}/clips/${clipId}/ai-cutout`),

  // Phase 4 (SRD §9): fetches the Meta OAuth URL via the normal authenticated request() path
  // (a bearer token can't ride along on a plain <a href> navigation, and a `?token=` query
  // param would put a credential in the URL/browser history — see the route's own comment).
  // The caller is expected to do `window.location.href = url` with the result.
  getInstagramConnectUrl: () => request<{ url: string }>("/auth/instagram/start"),

  requestPublish: (projectId: string, renderId: string, caption?: string) =>
    request<PublishJob>(`/projects/${projectId}/renders/${renderId}/publish`, {
      method: "POST",
      body: JSON.stringify({ caption }),
    }),

  getPublishJob: (id: string) => request<PublishJob>(`/publish-jobs/${id}`),
};
