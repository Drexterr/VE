import { getInstagramConnection } from "../../repositories/instagram_connections.js";
import { countPublishedInLast24h, createPublishJob, type PublishJobRow } from "../../repositories/publish_jobs.js";
import { getRenderJob } from "../../repositories/render_jobs.js";
import { enqueuePublishJob } from "../../queue/index.js";
import { presignDownload } from "../storage.js";
import { createInstagramClient, type InstagramClient } from "./instagram-client.js";

export class NotConnectedError extends Error {}
export class RateLimitExceededError extends Error {}
export class PublishRequestError extends Error {}

// SRD §9: "Reels support up to roughly 90 seconds via the Graph API... validate current limits
// against Meta's live docs at build time, as these figures shift." This is today's documented
// figure, not a hardcoded platform guarantee — revisit before this ships for real.
export const MAX_REELS_DURATION_SEC = 90;
// SRD §9: 100 API-published posts per rolling 24h window.
export const RATE_LIMIT_WINDOW_POSTS = 100;

/**
 * Kicks off a publish: validates the account is connected, the rate limit isn't exceeded, and
 * the render is a completed, in-limits Reel, then creates the Instagram media container (step 1
 * of SRD §9's async model) and hands off to the `publish` queue to poll it to completion —
 * mirrors ADR-007's render-job pattern (create + queue, never run the slow async part inline in
 * the request handler).
 */
export async function requestPublish(params: {
  userId: string;
  renderJobId: string;
  caption?: string;
  client?: InstagramClient;
}): Promise<PublishJobRow> {
  const connection = await getInstagramConnection(params.userId);
  if (!connection) {
    throw new NotConnectedError("no connected Instagram account — connect one first via GET /auth/instagram/start");
  }

  const publishedCount = await countPublishedInLast24h(params.userId);
  if (publishedCount >= RATE_LIMIT_WINDOW_POSTS) {
    throw new RateLimitExceededError(`rate limit: ${publishedCount}/${RATE_LIMIT_WINDOW_POSTS} posts published in the last 24h (SRD §9)`);
  }

  const renderJob = await getRenderJob(params.renderJobId);
  if (!renderJob || renderJob.status !== "completed" || !renderJob.output_key) {
    throw new PublishRequestError("render job is not completed yet — nothing to publish");
  }
  if (renderJob.duration_sec && renderJob.duration_sec > MAX_REELS_DURATION_SEC) {
    throw new PublishRequestError(
      `render is ${renderJob.duration_sec.toFixed(1)}s, exceeding the ${MAX_REELS_DURATION_SEC}s Reels limit (SRD §9)`,
    );
  }

  const client = params.client ?? createInstagramClient();
  // The Graph API fetches the video itself server-to-server when creating the container, so it
  // needs a URL it can reach — a presigned download URL, not our internal storage key.
  const videoUrl = await presignDownload(renderJob.output_key);
  const { containerId } = await client.createMediaContainer({
    igBusinessAccountId: connection.ig_business_account_id,
    pageAccessToken: connection.access_token,
    videoUrl,
    caption: params.caption,
  });

  const publishJob = await createPublishJob({
    renderJobId: params.renderJobId,
    userId: params.userId,
    igContainerId: containerId,
    caption: params.caption,
  });
  await enqueuePublishJob({ publish_job_id: publishJob.id });
  return publishJob;
}
