import jwt from "jsonwebtoken";
import { config } from "../../config/index.js";

export class InvalidTokenError extends Error {}

type AccessTokenPayload = { sub: string; purpose: "access" };
type OAuthStatePayload = { sub: string; purpose: "instagram_oauth_state" };

/** Session token handed to the client on signup/login; sent back as `Authorization: Bearer <token>`. */
export function signAccessToken(userId: string): string {
  const payload: AccessTokenPayload = { sub: userId, purpose: "access" };
  // @types/jsonwebtoken types `expiresIn` as a branded string literal union (`ms`'s StringValue),
  // not plain `string` — config.jwtExpiresIn comes from an env var, so it's necessarily a plain
  // string at the type level even though its runtime value ("7d") is valid. jwt.sign itself
  // still parses/validates the actual value at runtime; this cast doesn't skip that.
  const options: jwt.SignOptions = { expiresIn: config.jwtExpiresIn as jwt.SignOptions["expiresIn"] };
  return jwt.sign(payload, config.jwtSecret, options);
}

/** Returns the verified userId, or throws InvalidTokenError — never returns a value for a bad token. */
export function verifyAccessToken(token: string): string {
  try {
    const decoded = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    if (decoded.purpose !== "access" || typeof decoded.sub !== "string") {
      throw new InvalidTokenError("not an access token");
    }
    return decoded.sub;
  } catch (err) {
    if (err instanceof InvalidTokenError) throw err;
    throw new InvalidTokenError("invalid or expired token");
  }
}

// The Instagram OAuth `state` param used to carry a raw, unverified user_id (services/publish/
// connect.ts) — anyone could hit /auth/instagram/callback?state=<victim's user id> and attach
// their own Instagram connection to someone else's account. Signing it the same way as a real
// CSRF-state token closes that; 10 minutes is generous for a redirect round-trip through Meta's
// consent screen but short enough that a leaked/logged URL isn't a standing risk.
const OAUTH_STATE_TTL = "10m";

export function signOAuthState(userId: string): string {
  const payload: OAuthStatePayload = { sub: userId, purpose: "instagram_oauth_state" };
  return jwt.sign(payload, config.oauthStateSecret, { expiresIn: OAUTH_STATE_TTL });
}

export function verifyOAuthState(state: string): string {
  try {
    const decoded = jwt.verify(state, config.oauthStateSecret) as jwt.JwtPayload;
    if (decoded.purpose !== "instagram_oauth_state" || typeof decoded.sub !== "string") {
      throw new InvalidTokenError("not an oauth state token");
    }
    return decoded.sub;
  } catch (err) {
    if (err instanceof InvalidTokenError) throw err;
    throw new InvalidTokenError("invalid or expired oauth state");
  }
}
