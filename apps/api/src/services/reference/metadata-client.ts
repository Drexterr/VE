import { config } from "../../config/index.js";

export type ResolvedReferenceMedia = { mediaUrl: string; platform: string };

/**
 * Interface-injected (same pattern as `AgentClient`/`StubAgentClient`, ADR-014's neighbor) so the
 * "fetch an official media URL, or fail closed" boundary (ADR-002) is testable without live
 * platform credentials, and swappable per-platform without touching the analysis pipeline that
 * consumes it.
 */
export interface ReferenceMetadataClient {
  /** Resolves a public post URL to an official, non-scraped media URL — or null if none exists. */
  resolveOfficialMedia(sourceUrl: string): Promise<ResolvedReferenceMedia | null>;
}

/**
 * Real Instagram oEmbed client (per ADR-002: "fetch official platform oEmbed/API metadata").
 *
 * Important, verified-against-the-real-API limitation (DECISIONS.md ADR-002's Phase 3 addendum):
 * Instagram's oEmbed response for a public post (`thumbnail_url`, `html`, `author_name`, ...)
 * does not include a raw, directly-downloadable video URL — that's simply not a field oEmbed
 * exposes for arbitrary posts. This client therefore returns null for the overwhelming majority
 * of real Instagram URLs, and that is correct, intended, fail-closed behavior per ADR-002, not a
 * bug to route around with a scraper. A future integration with proper Business-tier Graph API
 * permissions on the post owner's own account could resolve real media URLs; this client is the
 * seam where that would plug in.
 */
export class InstagramOEmbedClient implements ReferenceMetadataClient {
  constructor(private accessToken: string) {}

  async resolveOfficialMedia(sourceUrl: string): Promise<ResolvedReferenceMedia | null> {
    if (!/^https?:\/\/(www\.)?instagram\.com\//.test(sourceUrl)) return null;

    const oembedUrl = `https://graph.facebook.com/v19.0/instagram_oembed?url=${encodeURIComponent(sourceUrl)}&access_token=${encodeURIComponent(this.accessToken)}`;
    const res = await fetch(oembedUrl);
    if (!res.ok) return null; // fail closed (ADR-002) — never fall back to scraping

    const body = (await res.json()) as Record<string, unknown>;
    // No `media_url`-shaped field exists in Instagram's real oEmbed response — see the class
    // doc comment. Nothing to extract; fail closed.
    void body;
    return null;
  }
}

/**
 * Deterministic, zero-cost stand-in for local dev/tests (STUB_REFERENCE_CLIENT=true, same
 * pattern as StubAgentClient) — proves the "resolve -> fetch -> analyze -> discard" pipeline
 * mechanics end-to-end using a local fixture URL, without needing real platform credentials.
 */
export class StubReferenceMetadataClient implements ReferenceMetadataClient {
  constructor(private fixtureMediaUrl: string) {}

  async resolveOfficialMedia(_sourceUrl: string): Promise<ResolvedReferenceMedia | null> {
    if (!this.fixtureMediaUrl) return null;
    return { mediaUrl: this.fixtureMediaUrl, platform: "stub" };
  }
}

export function createReferenceMetadataClient(): ReferenceMetadataClient {
  if (config.stubReferenceClient) return new StubReferenceMetadataClient(config.stubReferenceMediaUrl);
  if (!config.instagramOEmbedAccessToken) {
    throw new Error("INSTAGRAM_OEMBED_ACCESS_TOKEN is required when STUB_REFERENCE_CLIENT is not true");
  }
  return new InstagramOEmbedClient(config.instagramOEmbedAccessToken);
}
