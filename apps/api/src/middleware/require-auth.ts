import type { NextFunction, Request, Response } from "express";
import { InvalidTokenError as InvalidJwtError, verifyAccessToken } from "../services/auth/tokens.js";
import { InvalidTokenError as InvalidPatError, verifyPAT } from "../services/auth/pat.js";

/**
 * Verifies `Authorization: Bearer <jwt | pat_...>` and sets req.userId.
 * Supports both web-session JWTs (7-day browser sessions) and Personal Access Tokens (PATs)
 * for local MCP clients. Does NOT check resource ownership by itself — pair with requireProjectOwner
 * for project-scoped routes.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ error: "missing or malformed Authorization header" });
    return;
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    res.status(401).json({ error: "missing or malformed Authorization header" });
    return;
  }

  if (token.startsWith("pat_")) {
    try {
      req.userId = await verifyPAT(token);
      req.authMethod = "pat";
      next();
      return;
    } catch (err) {
      if (err instanceof InvalidPatError) {
        res.status(401).json({ error: "invalid, revoked, or expired personal access token" });
        return;
      }
      next(err);
      return;
    }
  }

  try {
    req.userId = verifyAccessToken(token);
    req.authMethod = "jwt";
    next();
  } catch (err) {
    if (err instanceof InvalidJwtError) {
      res.status(401).json({ error: "invalid or expired token" });
      return;
    }
    next(err);
  }
}
