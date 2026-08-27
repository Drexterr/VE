import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import { config } from "../../config/index.js";
import { InvalidTokenError, signAccessToken, signOAuthState, verifyAccessToken, verifyOAuthState } from "./tokens.js";

describe("access tokens", () => {
  it("round-trips a userId through sign/verify", () => {
    const userId = randomUUID();
    const token = signAccessToken(userId);
    expect(verifyAccessToken(token)).toBe(userId);
  });

  it("rejects a malformed token", () => {
    expect(() => verifyAccessToken("not-a-real-jwt")).toThrow(InvalidTokenError);
  });

  it("rejects a token signed with the wrong secret", () => {
    const forged = jwt.sign({ sub: randomUUID(), purpose: "access" }, "wrong-secret");
    expect(() => verifyAccessToken(forged)).toThrow(InvalidTokenError);
  });

  it("rejects an oauth-state token presented as an access token — the two purposes aren't interchangeable", () => {
    const userId = randomUUID();
    // Even if someone tried signing an access-shaped payload with the oauth-state secret, a
    // real cross-purpose replay needs *both* the right secret and the right `purpose` claim —
    // this checks the purpose check specifically, using the same secret on purpose.
    const wrongPurpose = jwt.sign({ sub: userId, purpose: "instagram_oauth_state" }, config.jwtSecret);
    expect(() => verifyAccessToken(wrongPurpose)).toThrow(InvalidTokenError);
  });

  it("rejects an already-expired token", () => {
    const expired = jwt.sign({ sub: randomUUID(), purpose: "access" }, config.jwtSecret, { expiresIn: -1 });
    expect(() => verifyAccessToken(expired)).toThrow(InvalidTokenError);
  });
});

describe("oauth state tokens", () => {
  it("round-trips a userId through sign/verify", () => {
    const userId = randomUUID();
    const state = signOAuthState(userId);
    expect(verifyOAuthState(state)).toBe(userId);
  });

  it("rejects a forged/tampered state value", () => {
    expect(() => verifyOAuthState("not-a-real-token")).toThrow(InvalidTokenError);
  });

  it("rejects a state token signed with the access-token secret instead of the oauth-state secret", () => {
    const userId = randomUUID();
    const wrongSecret = jwt.sign({ sub: userId, purpose: "instagram_oauth_state" }, config.jwtSecret);
    expect(() => verifyOAuthState(wrongSecret)).toThrow(InvalidTokenError);
  });

  it("rejects an access token presented as oauth state — separate secrets AND separate purpose claims", () => {
    const userId = randomUUID();
    const accessToken = signAccessToken(userId);
    expect(() => verifyOAuthState(accessToken)).toThrow(InvalidTokenError);
  });
});
