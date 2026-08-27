import { Router } from "express";
import { config } from "../config/index.js";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requireProjectOwner } from "../middleware/require-project-owner.js";
import { getPublishJob } from "../repositories/publish_jobs.js";
import { InvalidTokenError, signOAuthState, verifyOAuthState } from "../services/auth/tokens.js";
import { buildInstagramOAuthUrl, completeInstagramConnect, InstagramConnectError } from "../services/publish/connect.js";
import { NotConnectedError, PublishRequestError, RateLimitExceededError, requestPublish } from "../services/publish/publish.js";

export const publishRouter = Router();

// Phase 4 / SRD §9: step 0 of Meta's OAuth flow. Requires a real session now (requireAuth)
// rather than trusting a `user_id` query param outright (ADR-017) — the initiating user comes
// from the verified token, and `state` carries a *signed* reference back to them
// (services/auth/tokens.ts's signOAuthState) so the callback below can't be tricked into
// attaching a connection to someone else's account via a forged state value.
//
// Returns the target URL as JSON rather than a 302 — requireAuth needs the bearer token in an
// Authorization header, which a plain `<a href>` browser navigation can't send, and the
// alternative (a `?token=` query param) would put a bearer credential in the URL/browser
// history/server logs, which this project's own data-handling posture rules out. The web app
// fetches this with its normal authenticated request() helper, then does the top-level
// navigation itself (`window.location.href = url`).
publishRouter.get(
  "/auth/instagram/start",
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ url: buildInstagramOAuthUrl(signOAuthState(req.userId!)) });
  }),
);

publishRouter.get(
  "/auth/instagram/callback",
  asyncHandler(async (req, res) => {
    const { code, state } = req.query;
    if (typeof code !== "string" || typeof state !== "string") {
      return res.status(400).json({ error: "code and state are required" });
    }

    let userId: string;
    try {
      userId = verifyOAuthState(state);
    } catch (err) {
      if (err instanceof InvalidTokenError) {
        return res.redirect(`${config.webAppUrl}/?instagram_connect_error=${encodeURIComponent("invalid or expired oauth state")}`);
      }
      throw err;
    }

    try {
      await completeInstagramConnect({ code, userId });
      res.redirect(`${config.webAppUrl}/?instagram_connected=1`);
    } catch (err) {
      if (err instanceof InstagramConnectError) {
        return res.redirect(`${config.webAppUrl}/?instagram_connect_error=${encodeURIComponent(err.message)}`);
      }
      throw err;
    }
  }),
);

publishRouter.post(
  "/projects/:projectId/renders/:renderId/publish",
  requireAuth,
  requireProjectOwner("projectId"),
  asyncHandler(async (req, res) => {
    try {
      const publishJob = await requestPublish({
        userId: req.project!.user_id,
        renderJobId: req.params.renderId,
        caption: typeof req.body?.caption === "string" ? req.body.caption : undefined,
      });
      res.status(202).json(publishJob);
    } catch (err) {
      if (err instanceof NotConnectedError) return res.status(409).json({ error: err.message });
      if (err instanceof RateLimitExceededError) return res.status(429).json({ error: err.message });
      if (err instanceof PublishRequestError) return res.status(422).json({ error: err.message });
      throw err;
    }
  }),
);

publishRouter.get(
  "/publish-jobs/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const job = await getPublishJob(req.params.id);
    // Same not-found-hides-existence posture as GET /renders/:id (ADR-017) — a publish_jobs row
    // carries user_id directly (migrations/000005_publishing.sql), so no extra project lookup
    // is needed to check ownership here.
    if (!job || job.user_id !== req.userId) return res.status(404).json({ error: "not found" });
    res.json(job);
  }),
);
