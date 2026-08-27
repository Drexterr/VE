import type { NextFunction, Request, Response } from "express";
import { config } from "../config/index.js";

/**
 * Gates service-to-service endpoints (the ML sidecar's ingest/cutout callbacks, internal
 * metrics) behind a shared secret — previously any caller could POST fabricated analysis data
 * to /media/:id/analysis or mark an arbitrary media/cutout failed, with zero verification. Not
 * a user-facing auth path (no per-user identity here, just "is this the ML sidecar").
 */
export function requireInternalService(req: Request, res: Response, next: NextFunction): void {
  const token = req.headers["x-internal-token"];
  if (token !== config.internalApiToken) {
    res.status(401).json({ error: "missing or invalid internal service token" });
    return;
  }
  next();
}
