import { Router } from "express";
import { config } from "../config/index.js";
import { asyncHandler } from "../middleware/async-handler.js";
import { getPublishJob } from "../repositories/publish_jobs.js";
import { getProject } from "../repositories/projects.js";
import { buildInstagramOAuthUrl, completeInstagramConnect, InstagramConnectError } from "../services/publish/connect.js";
import { NotConnectedError, PublishRequestError, RateLimitExceededError, requestPublish } from "../services/publish/publish.js";

export const publishRouter = Router();

// Phase 4 / SRD §9: step 0 of Meta's OAuth flow — redirects to Meta's consent screen. This
// project has no session/login system (see connect.ts's comment on `state`), so the initiating
// user is passed explicitly rather than read from a session.
publishRouter.get(
  "/auth/instagram/start",
  asyncHandler(async (req, res) => {
    const userId = req.query.user_id;
    if (typeof userId !== "string" || !userId) return res.status(400).json({ error: "user_id is required" });
    res.redirect(buildInstagramOAuthUrl(userId));
  }),
);

publishRouter.get(
  "/auth/instagram/callback",
  asyncHandler(async (req, res) => {
    const { code, state } = req.query;
    if (typeof code !== "string" || typeof state !== "string") {
      return res.status(400).json({ error: "code and state are required" });
    }

    try {
      await completeInstagramConnect({ code, userId: state });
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
  asyncHandler(async (req, res) => {
    const project = await getProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: "project not found" });

    try {
      const publishJob = await requestPublish({
        userId: project.user_id,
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
  asyncHandler(async (req, res) => {
    const job = await getPublishJob(req.params.id);
    if (!job) return res.status(404).json({ error: "not found" });
    res.json(job);
  }),
);
