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

/**
 * Builds the URL to redirect the user to for Meta's consent screen (step 0 of SRD §9's flow).
 * `state` must already be a signed token (services/auth/tokens.ts's signOAuthState) naming the
 * initiating user — the callback verifies that signature (ADR-017) rather than trusting a raw
 * user id round-tripped through the query string, which would let anyone attach an Instagram
 * connection to an arbitrary account by forging `state`.
 */
export function buildInstagramOAuthUrl(state: string): string {
  const url = new URL("https://www.facebook.com/v19.0/dialog/oauth");
  url.searchParams.set("client_id", config.metaAppId);
  url.searchParams.set("redirect_uri", config.metaOAuthRedirectUri);
  url.searchParams.set("scope", OAUTH_SCOPES);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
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
