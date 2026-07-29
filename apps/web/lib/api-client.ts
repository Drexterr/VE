import type { EDL, Operation } from "@reels/edl-schema";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export type Project = { id: string; user_id: string; name: string; current_edl_version_id: string | null };
export type Media = {
  id: string;
  project_id: string;
  storage_key: string;
  duration_sec: number | null;
  status: "pending" | "processing" | "ready" | "failed";
  error_msg: string | null;
};
export type Preset = { id: string; name: string; category: string; config: Record<string, unknown> };

export type RenderJob = {
  id: string;
  status: "queued" | "processing" | "completed" | "failed";
  output_key: string | null;
  export_settings: { preview?: boolean } | null;
  duration_sec: number | null;
  file_size_bytes: number | null;
  duration_ms: number | null;
  error_msg: string | null;
  download_url: string | null;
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
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${await res.text()}`);
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const api = {
  createProject: (userId: string, name: string) =>
    request<Project>("/projects", { method: "POST", body: JSON.stringify({ user_id: userId, name }) }),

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

  // Phase 4 (SRD §9): GET /auth/instagram/start is a redirect, not a fetch target — this just
  // builds the URL for the caller to navigate the browser to (Meta's OAuth consent screen).
  instagramConnectUrl: (userId: string) => `${API_URL}/auth/instagram/start?user_id=${encodeURIComponent(userId)}`,

  requestPublish: (projectId: string, renderId: string, caption?: string) =>
    request<PublishJob>(`/projects/${projectId}/renders/${renderId}/publish`, {
      method: "POST",
      body: JSON.stringify({ caption }),
    }),

  getPublishJob: (id: string) => request<PublishJob>(`/publish-jobs/${id}`),
};
