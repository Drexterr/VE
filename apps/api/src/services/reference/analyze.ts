import { config } from "../../config/index.js";
import {
  createPendingReferenceProfile,
  markReferenceProfileFailed,
  markReferenceProfileReady,
  type ReferenceProfileRow,
} from "../../repositories/reference_profiles.js";
import { createReferenceMetadataClient, type ReferenceMetadataClient } from "./metadata-client.js";

export class ReferenceAnalysisError extends Error {}

/**
 * Phase 3 (ADR-002): resolves `sourceUrl` to an official media URL — failing closed, never
 * scraping, if none exists — then asks the ML sidecar to analyze it and discard it. No row is
 * written at all for a URL that never resolves (ADR-002's "fail closed" is about not touching
 * the source, not about leaving an audit trail of every attempt); once resolution succeeds, a
 * `pending` row is written before the (possibly slow) analysis call, so a crash mid-analysis
 * still leaves a visible, not-silently-lost record.
 */
export async function analyzeReferenceUrl(params: {
  projectId: string;
  sourceUrl: string;
  client?: ReferenceMetadataClient;
}): Promise<ReferenceProfileRow> {
  const client = params.client ?? createReferenceMetadataClient();
  const resolved = await client.resolveOfficialMedia(params.sourceUrl);
  if (!resolved) {
    throw new ReferenceAnalysisError(
      "no official metadata route available for this URL — cannot analyze without scraping (ADR-002); this is the expected outcome for most reference links, not an error to work around",
    );
  }

  const pending = await createPendingReferenceProfile({
    projectId: params.projectId,
    sourceUrl: params.sourceUrl,
    platform: resolved.platform,
  });

  try {
    const res = await fetch(`${config.mlSidecarUrl}/analyze/reference`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ media_url: resolved.mediaUrl }),
    });
    if (!res.ok) {
      throw new Error(`ML sidecar analysis failed: ${res.status} ${await res.text()}`);
    }
    const body = (await res.json()) as { structural_profile: unknown };
    return await markReferenceProfileReady(pending.id, body.structural_profile);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markReferenceProfileFailed(pending.id, message);
    throw err;
  }
}
