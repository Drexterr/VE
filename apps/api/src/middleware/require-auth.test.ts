import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { requireAuth } from "./require-auth.js";
import * as tokensService from "../services/auth/tokens.js";
import * as patService from "../services/auth/pat.js";

function mockRequestResponse(authHeader?: string) {
  const req = {
    headers: {
      ...(authHeader ? { authorization: authHeader } : {}),
    },
    userId: undefined,
  } as unknown as Request;

  let statusCode = 200;
  let jsonBody: any = null;

  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: any) {
      jsonBody = body;
      return this;
    },
  } as unknown as Response;

  const next = vi.fn() as NextFunction;

  return {
    req,
    res,
    next,
    getStatus: () => statusCode,
    getBody: () => jsonBody,
  };
}

describe("requireAuth Middleware", () => {
  it("rejects missing Authorization header with 401", async () => {
    const { req, res, next, getStatus, getBody } = mockRequestResponse();

    await requireAuth(req, res, next);

    expect(getStatus()).toBe(401);
    expect(getBody().error).toContain("missing or malformed Authorization header");
    expect(next).not.toHaveBeenCalled();
  });

  it("rejects non-Bearer Authorization header with 401", async () => {
    const { req, res, next, getStatus, getBody } = mockRequestResponse("Basic abc123");

    await requireAuth(req, res, next);

    expect(getStatus()).toBe(401);
    expect(getBody().error).toContain("missing or malformed Authorization header");
    expect(next).not.toHaveBeenCalled();
  });

  it("authenticates valid JWT Bearer token, sets req.userId, and records authMethod='jwt'", async () => {
    const userId = randomUUID();
    const jwtSpy = vi.spyOn(tokensService, "verifyAccessToken").mockReturnValue(userId);
    const { req, res, next } = mockRequestResponse("Bearer valid_jwt_token");

    await requireAuth(req, res, next);

    expect(jwtSpy).toHaveBeenCalledWith("valid_jwt_token");
    expect(req.userId).toBe(userId);
    // routes/edl.ts (and the ai-cutout route) derive an EDL mutation's `actor` from this field,
    // not from anything the request body claims — a JWT session must never be attributable to
    // "mcp".
    expect(req.authMethod).toBe("jwt");
    expect(next).toHaveBeenCalled();

    jwtSpy.mockRestore();
  });

  it("authenticates valid PAT Bearer token (pat_ prefix), sets req.userId, and records authMethod='pat'", async () => {
    const userId = randomUUID();
    const patSpy = vi.spyOn(patService, "verifyPAT").mockResolvedValue(userId);
    const { req, res, next } = mockRequestResponse("Bearer pat_secret_token_123");

    await requireAuth(req, res, next);

    expect(patSpy).toHaveBeenCalledWith("pat_secret_token_123");
    expect(req.userId).toBe(userId);
    expect(req.authMethod).toBe("pat");
    expect(next).toHaveBeenCalled();

    patSpy.mockRestore();
  });

  it("rejects invalid PAT with 401", async () => {
    const patSpy = vi.spyOn(patService, "verifyPAT").mockRejectedValue(new patService.InvalidTokenError("invalid pat"));
    const { req, res, next, getStatus, getBody } = mockRequestResponse("Bearer pat_bad_token");

    await requireAuth(req, res, next);

    expect(getStatus()).toBe(401);
    expect(getBody().error).toContain("invalid, revoked, or expired personal access token");
    expect(next).not.toHaveBeenCalled();

    patSpy.mockRestore();
  });

  it("rejects invalid JWT with 401", async () => {
    const jwtSpy = vi.spyOn(tokensService, "verifyAccessToken").mockImplementation(() => {
      throw new tokensService.InvalidTokenError("invalid jwt");
    });
    const { req, res, next, getStatus, getBody } = mockRequestResponse("Bearer bad_jwt");

    await requireAuth(req, res, next);

    expect(getStatus()).toBe(401);
    expect(getBody().error).toContain("invalid or expired token");
    expect(next).not.toHaveBeenCalled();

    jwtSpy.mockRestore();
  });
});
