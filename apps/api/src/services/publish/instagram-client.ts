import { config } from "../../config/index.js";

/**
 * Meta Graph API client for Phase 4 publishing (SRD §9, NFR-5). Interface-injected — same
 * pattern as `AgentClient`/`ReferenceMetadataClient` — so the container-create/poll/publish state
 * machine is testable without a live, App-Review-approved Meta app (see DECISIONS.md's Phase 4
 * addendum to ADR-003: that approval is a human/business task, not something this session has).
 */

export type ExchangedToken = { accessToken: string; expiresInSec: number };
export type ConnectedAccount = { igBusinessAccountId: string; igPageId: string; pageAccessToken: string };
export type ContainerStatus = "IN_PROGRESS" | "FINISHED" | "ERROR";

export interface InstagramClient {
  /** Step 1 of Meta's OAuth flow: authorization code -> a user access token. */
  exchangeCodeForToken(code: string, redirectUri: string): Promise<ExchangedToken>;
  /** Resolves the Facebook Page (and its linked Instagram Business Account) the user manages —
   * null if they have no eligible Page/Business account (SRD §9's account-type requirement). */
  getConnectedAccount(userAccessToken: string): Promise<ConnectedAccount | null>;
  /** Step 1 of the container publish model (SRD §9) — does not publish yet. */
  createMediaContainer(params: { igBusinessAccountId: string; pageAccessToken: string; videoUrl: string; caption?: string }): Promise<{
    containerId: string;
  }>;
  /** Step 2 — poll until "FINISHED" before publishing; "ERROR" means the container failed processing. */
  getContainerStatus(containerId: string, pageAccessToken: string): Promise<ContainerStatus>;
  /** Step 3 — only valid once the container's status is "FINISHED". */
  publishContainer(params: { igBusinessAccountId: string; containerId: string; pageAccessToken: string }): Promise<{ igMediaId: string }>;
}

const GRAPH_API_BASE = "https://graph.facebook.com/v19.0";

export class MetaGraphInstagramClient implements InstagramClient {
  constructor(
    private appId: string,
    private appSecret: string,
  ) {}

  async exchangeCodeForToken(code: string, redirectUri: string): Promise<ExchangedToken> {
    const url = `${GRAPH_API_BASE}/oauth/access_token?client_id=${encodeURIComponent(this.appId)}&client_secret=${encodeURIComponent(this.appSecret)}&redirect_uri=${encodeURIComponent(redirectUri)}&code=${encodeURIComponent(code)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Meta token exchange failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    return { accessToken: body.access_token, expiresInSec: body.expires_in };
  }

  async getConnectedAccount(userAccessToken: string): Promise<ConnectedAccount | null> {
    const pagesRes = await fetch(`${GRAPH_API_BASE}/me/accounts?access_token=${encodeURIComponent(userAccessToken)}`);
    if (!pagesRes.ok) return null;
    const pagesBody = (await pagesRes.json()) as { data: Array<{ id: string; access_token: string }> };
    const page = pagesBody.data[0];
    if (!page) return null; // no Facebook Page — SRD §9's eligibility requirement not met

    const igRes = await fetch(
      `${GRAPH_API_BASE}/${page.id}?fields=instagram_business_account&access_token=${encodeURIComponent(page.access_token)}`,
    );
    if (!igRes.ok) return null;
    const igBody = (await igRes.json()) as { instagram_business_account?: { id: string } };
    if (!igBody.instagram_business_account) return null; // Page has no linked IG Business account

    return { igBusinessAccountId: igBody.instagram_business_account.id, igPageId: page.id, pageAccessToken: page.access_token };
  }

  async createMediaContainer(params: {
    igBusinessAccountId: string;
    pageAccessToken: string;
    videoUrl: string;
    caption?: string;
  }): Promise<{ containerId: string }> {
    const url = new URL(`${GRAPH_API_BASE}/${params.igBusinessAccountId}/media`);
    url.searchParams.set("media_type", "REELS");
    url.searchParams.set("video_url", params.videoUrl);
    if (params.caption) url.searchParams.set("caption", params.caption);
    url.searchParams.set("access_token", params.pageAccessToken);

    const res = await fetch(url, { method: "POST" });
    if (!res.ok) throw new Error(`Meta container creation failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { id: string };
    return { containerId: body.id };
  }

  async getContainerStatus(containerId: string, pageAccessToken: string): Promise<ContainerStatus> {
    const res = await fetch(`${GRAPH_API_BASE}/${containerId}?fields=status_code&access_token=${encodeURIComponent(pageAccessToken)}`);
    if (!res.ok) throw new Error(`Meta container status check failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { status_code: ContainerStatus };
    return body.status_code;
  }

  async publishContainer(params: { igBusinessAccountId: string; containerId: string; pageAccessToken: string }): Promise<{
    igMediaId: string;
  }> {
    const url = new URL(`${GRAPH_API_BASE}/${params.igBusinessAccountId}/media_publish`);
    url.searchParams.set("creation_id", params.containerId);
    url.searchParams.set("access_token", params.pageAccessToken);

    const res = await fetch(url, { method: "POST" });
    if (!res.ok) throw new Error(`Meta publish failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { id: string };
    return { igMediaId: body.id };
  }
}

/**
 * Deterministic stand-in (STUB_INSTAGRAM_CLIENT=true, same pattern as StubAgentClient) — proves
 * the connect -> create container -> poll -> publish state machine end-to-end without a live
 * Meta app. `getContainerStatus` deliberately returns IN_PROGRESS on the first call per
 * container and FINISHED after that, so a caller that publishes on its very first status check
 * (skipping the poll loop) fails a test against this stub, the same way it would against the
 * real, genuinely-async Graph API.
 */
export class StubInstagramClient implements InstagramClient {
  private statusCallCounts = new Map<string, number>();

  async exchangeCodeForToken(_code: string, _redirectUri: string): Promise<ExchangedToken> {
    return { accessToken: "stub-user-token", expiresInSec: 3600 };
  }

  async getConnectedAccount(_userAccessToken: string): Promise<ConnectedAccount | null> {
    return { igBusinessAccountId: "stub-ig-business-id", igPageId: "stub-page-id", pageAccessToken: "stub-page-token" };
  }

  async createMediaContainer(): Promise<{ containerId: string }> {
    return { containerId: `stub-container-${Math.random().toString(36).slice(2)}` };
  }

  async getContainerStatus(containerId: string): Promise<ContainerStatus> {
    const calls = (this.statusCallCounts.get(containerId) ?? 0) + 1;
    this.statusCallCounts.set(containerId, calls);
    return calls === 1 ? "IN_PROGRESS" : "FINISHED";
  }

  async publishContainer(params: { containerId: string }): Promise<{ igMediaId: string }> {
    return { igMediaId: `stub-media-${params.containerId}` };
  }
}

export function createInstagramClient(): InstagramClient {
  if (config.stubInstagramClient) return new StubInstagramClient();
  if (!config.metaAppId || !config.metaAppSecret) {
    throw new Error("META_APP_ID and META_APP_SECRET are required when STUB_INSTAGRAM_CLIENT is not true");
  }
  return new MetaGraphInstagramClient(config.metaAppId, config.metaAppSecret);
}
