import cors from "cors";
import express from "express";
import { config } from "./config/index.js";
import { analysisRouter } from "./routes/analysis.js";
import { edlRouter } from "./routes/edl.js";
import { mediaRouter } from "./routes/media.js";
import { presetsRouter } from "./routes/presets.js";
import { projectsRouter } from "./routes/projects.js";
import { rendersRouter } from "./routes/renders.js";

const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => res.json({ status: "ok" }));

app.use("/projects", projectsRouter);
app.use("/media", mediaRouter);
app.use("/media", analysisRouter); // mounts POST /media/:mediaId/analysis + /failed (ML sidecar callback)
app.use("/projects", edlRouter); // mounts GET/PATCH /projects/:projectId/edl
app.use("/", rendersRouter); // mounts POST /projects/:projectId/renders + GET /renders/:id
app.use("/presets", presetsRouter);

// last-resort error handler — surfaces unexpected errors as 500 instead of hanging the request
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "internal server error" });
});

app.listen(config.port, () => {
  console.log(`api listening on :${config.port}`);
});
