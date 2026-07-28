import { config } from "../../config/index.js";
import { upsertInstagramConnection, type InstagramConnectionRow } from "../../repositories/instagram_connections.js";
import { createInstagramClient, type InstagramClient } from "./instagram-client.js";

export class InstagramConnectError extends Error {}

// SRD §9: instagram_business_basic + instagram_business_content_publish are the permissions a
// real Meta App Review submission requests; pages_show_list/pages_read_engagement are needed to
// resolve which Page (and its linked IG Business account) the user manages.
const OAUTH_SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "pages_show_list",
  "pages_read_engagement",
].join(",");

/** Builds the URL to redirect the user to for Meta's consent screen (step 0 of SRD §9's flow). */
export function buildInstagramOAuthUrl(userId: string): string {
  const url = new URL("https://www.facebook.com/v19.0/dialog/oauth");
  url.searchParams.set("client_id", config.metaAppId);
  url.searchParams.set("redirect_uri", config.metaOAuthRedirectUri);
  url.searchParams.set("scope", OAUTH_SCOPES);
  url.searchParams.set("response_type", "code");
  // `state` carries the initiating user_id so the callback (which has no session to read it
  // from — this project has no login system at all, per its dev_user_id/localStorage
  // convention elsewhere) knows which local account to attach the connection to. This is a
  // simplification consistent with the rest of the project's auth posture, not a
  // production-grade CSRF-state token.
  url.searchParams.set("state", userId);
  return url.toString();
}

/** Completes the OAuth flow: exchanges the code, resolves the connected Page/IG account, stores it. */
export async function completeInstagramConnect(params: {
  code: string;
  userId: string;
  client?: InstagramClient;
}): Promise<InstagramConnectionRow> {
  const client = params.client ?? createInstagramClient();

  const { accessToken, expiresInSec } = await client.exchangeCodeForToken(params.code, config.metaOAuthRedirectUri);
  const account = await client.getConnectedAccount(accessToken);
  if (!account) {
    throw new InstagramConnectError(
      "no eligible Instagram Business account found — publishing requires a Business account connected to a Facebook Page (SRD §9)",
    );
  }

  return upsertInstagramConnection({
    userId: params.userId,
    igBusinessAccountId: account.igBusinessAccountId,
    igPageId: account.igPageId,
    // Real deployments should store the long-lived PAGE access token (via a further
    // fb_exchange_token step) — using the short-lived one here is a dev-environment
    // simplification; see the migration's comment on encrypting this column at rest too.
    accessToken: account.pageAccessToken,
    tokenExpiresAt: new Date(Date.now() + expiresInSec * 1000),
  });
}
