import cors from "cors";
import express from "express";
import { agentRouter } from "./routes/agent.js";
import { aiCutoutRouter, cutoutCallbackRouter } from "./routes/ai-cutout.js";
import { analysisRouter } from "./routes/analysis.js";
import { authRouter } from "./routes/auth.js";
import { edlRouter } from "./routes/edl.js";
import { mediaRouter } from "./routes/media.js";
import { metricsRouter } from "./routes/metrics.js";
import { presetsRouter } from "./routes/presets.js";
import { projectsRouter } from "./routes/projects.js";
import { publishRouter } from "./routes/publish.js";
import { referenceRouter } from "./routes/reference.js";
import { rendersRouter } from "./routes/renders.js";

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get("/health", (_req, res) => res.json({ status: "ok" }));

  app.use("/auth", authRouter); // mounts POST /auth/signup, POST /auth/login, GET /auth/me
  app.use("/projects", projectsRouter);
  // ML sidecar -> API callbacks, not user-facing — gated by requireInternalService (a shared
  // service token), applied *per-route inside analysisRouter itself*, not as a middleware
  // passed to this app.use() call — see analysisRouter's own comment for why that distinction
  // matters (a mount-level middleware here would gate the entire "/media" prefix, including
  // mediaRouter's user-facing routes, which is a real bug this project shipped and caught via
  // app.test.ts — ADR-017). Mounted before mediaRouter so its two-segment routes
  // (/:mediaId/analysis, /:mediaId/failed) claim those specific paths first; every other
  // "/media/*" path falls through to mediaRouter untouched either way, regardless of order, now
  // that neither router uses a blanket router-wide auth check.
  app.use("/media", analysisRouter); // mounts POST /media/:mediaId/analysis + /failed
  app.use("/media", mediaRouter);
  app.use("/projects", edlRouter); // mounts GET/PATCH /projects/:projectId/edl
  app.use("/projects", agentRouter); // mounts POST /projects/:projectId/edits
  app.use("/projects", aiCutoutRouter); // mounts POST/GET /projects/:projectId/clips/:clipId/ai-cutout
  app.use("/internal/cutouts", cutoutCallbackRouter); // ML sidecar callback (requireInternalService is per-route inside)
  app.use("/projects", referenceRouter); // mounts POST/GET /projects/:projectId/reference-profiles
  app.use("/", rendersRouter); // mounts POST /projects/:projectId/renders + GET /renders/:id
  app.use("/presets", presetsRouter);
  app.use("/", publishRouter); // mounts /auth/instagram/*, POST .../publish, GET /publish-jobs/:id
  app.use("/", metricsRouter); // mounts GET /internal/metrics/queues (requireInternalService is per-route inside, NFR-6)

  // last-resort error handler — surfaces unexpected errors as 500 instead of hanging the request
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "internal server error" });
  });

  return app;
}
