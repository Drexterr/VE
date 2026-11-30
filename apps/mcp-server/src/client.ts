import type { EDL } from "@reels/edl-schema";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class ApiClient {
  constructor(
    private baseUrl: string,
    private pat: string,
  ) {}

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (this.pat) {
      headers["Authorization"] = `Bearer ${this.pat}`;
    }
    return headers;
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    if (!this.pat) {
      throw new ApiError(
        401,
        "UNAUTHENTICATED",
        "No Personal Access Token (PAT) configured. Please set REELS_PAT environment variable or pass --token flag.",
      );
    }

    const url = `${this.baseUrl}${path}`;
    const headers = { ...this.getHeaders(), ...(options.headers as Record<string, string>) };

    let res: Response;
    try {
      res = await fetch(url, { ...options, headers });
    } catch (err) {
      throw new ApiError(
        503,
        "SERVICE_UNAVAILABLE",
        `Could not connect to Reels API at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (res.status === 204) {
      return undefined as unknown as T;
    }

    let json: any;
    try {
      json = await res.json();
    } catch {
      json = null;
    }

    if (!res.ok) {
      const code =
        res.status === 401
          ? "UNAUTHENTICATED"
          : res.status === 403
            ? "UNAUTHORIZED"
            : res.status === 404
              ? "NOT_FOUND"
              : res.status === 400
                ? "INVALID_REQUEST"
                : res.status === 402
                  ? "INSUFFICIENT_CREDITS"
                  : res.status === 409
                    ? "CONFLICT"
                    : "INTERNAL_ERROR";

      const message = json?.error ?? json?.message ?? `API error (status ${res.status})`;
      throw new ApiError(res.status, code, message, json?.details);
    }

    return json as T;
  }

  // --- Project Read Tools ---
  async listProjects(): Promise<any[]> {
    return this.request<any[]>("/projects");
  }

  async getProject(projectId: string): Promise<any> {
    return this.request<any>(`/projects/${encodeURIComponent(projectId)}`);
  }

  // --- EDL Tools ---
  async getEdl(projectId: string): Promise<EDL> {
    return this.request<EDL>(`/projects/${encodeURIComponent(projectId)}/edl`);
  }

  async getEdlHistory(projectId: string): Promise<any[]> {
    return this.request<any[]>(`/projects/${encodeURIComponent(projectId)}/edl/history`);
  }

  async revertEdl(projectId: string, edlVersionId: string): Promise<{ edl: EDL }> {
    return this.request<{ edl: EDL }>(`/projects/${encodeURIComponent(projectId)}/edl/revert`, {
      method: "POST",
      body: JSON.stringify({ edl_version_id: edlVersionId }),
    });
  }

  // --- Mutation Tool Path (ADR-001 / ADR-010: single validated path) ---
  // No `actor` field in the body — the API derives it server-side from the PAT this client
  // authenticates with (req.authMethod === "pat" -> "mcp"), never from anything the caller
  // supplies. A body-level actor field used to be trusted here and was a real, live spoofing
  // bug (any JWT-authenticated web session could claim actor="agent"); removed rather than left
  // as a harmless-looking no-op, so nothing about this client's shape implies the server still
  // reads it.
  async patchEdl(projectId: string, operation: unknown, reasoning: string): Promise<{ edl: EDL; edlVersionId: string }> {
    return this.request<{ edl: EDL; edlVersionId: string }>(`/projects/${encodeURIComponent(projectId)}/edl`, {
      method: "PATCH",
      body: JSON.stringify({ operation, reasoning }),
    });
  }

  // --- Media Read Tools ---
  async listMedia(projectId: string): Promise<any[]> {
    return this.request<any[]>(`/media?project_id=${encodeURIComponent(projectId)}`);
  }

  async getMedia(mediaId: string): Promise<any> {
    return this.request<any>(`/media/${encodeURIComponent(mediaId)}`);
  }

  async getMediaAnalysis(mediaId: string): Promise<any> {
    return this.request<any>(`/media/${encodeURIComponent(mediaId)}/analysis`);
  }

  // --- Preset & Reference Tools ---
  async listPresets(): Promise<any[]> {
    return this.request<any[]>("/presets");
  }

  async listReferenceProfiles(projectId: string): Promise<any[]> {
    return this.request<any[]>(`/projects/${encodeURIComponent(projectId)}/reference-profiles`);
  }

  // --- Render Lifecycle Tools (ADR-024) ---
  async createRender(projectId: string, exportSettings: unknown): Promise<any> {
    return this.request<any>(`/projects/${encodeURIComponent(projectId)}/renders`, {
      method: "POST",
      body: JSON.stringify({ export_settings: exportSettings }),
    });
  }

  async getRender(renderId: string): Promise<any> {
    return this.request<any>(`/renders/${encodeURIComponent(renderId)}`);
  }

  async cancelRender(renderId: string): Promise<any> {
    return this.request<any>(`/renders/${encodeURIComponent(renderId)}/cancel`, {
      method: "POST",
    });
  }

  async retryRender(renderId: string): Promise<any> {
    return this.request<any>(`/renders/${encodeURIComponent(renderId)}/retry`, {
      method: "POST",
    });
  }
}
