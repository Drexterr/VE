import cors from "cors";
import express from "express";
import { agentRouter } from "./routes/agent.js";
import { aiCutoutRouter, cutoutCallbackRouter } from "./routes/ai-cutout.js";
import { analysisRouter } from "./routes/analysis.js";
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

  app.use("/projects", projectsRouter);
  app.use("/media", mediaRouter);
  app.use("/media", analysisRouter); // mounts POST /media/:mediaId/analysis + /failed (ML sidecar callback)
  app.use("/projects", edlRouter); // mounts GET/PATCH /projects/:projectId/edl
  app.use("/projects", agentRouter); // mounts POST /projects/:projectId/edits
  app.use("/projects", aiCutoutRouter); // mounts POST/GET /projects/:projectId/clips/:clipId/ai-cutout
  app.use("/internal/cutouts", cutoutCallbackRouter); // ML sidecar callback
  app.use("/projects", referenceRouter); // mounts POST/GET /projects/:projectId/reference-profiles
  app.use("/", rendersRouter); // mounts POST /projects/:projectId/renders + GET /renders/:id
  app.use("/presets", presetsRouter);
  app.use("/", publishRouter); // mounts /auth/instagram/*, POST .../publish, GET /publish-jobs/:id
  app.use("/", metricsRouter); // mounts GET /internal/metrics/queues (autoscaling signal, NFR-6)

  // last-resort error handler — surfaces unexpected errors as 500 instead of hanging the request
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "internal server error" });
  });

  return app;
}
