import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { getUserById } from "../repositories/users.js";
import { createPAT, listPATs, revokePAT } from "../services/auth/pat.js";
import { EmailInUseError, InvalidCredentialsError, login, signup, WeakPasswordError } from "../services/auth/signup-login.js";

export const authRouter = Router();

function isValidEmail(email: unknown): email is string {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

authRouter.post(
  "/signup",
  asyncHandler(async (req, res) => {
    const { email, password } = req.body ?? {};
    if (!isValidEmail(email) || typeof password !== "string") {
      return res.status(400).json({ error: "a valid email and password are required" });
    }

    try {
      const { user, token } = await signup(email, password);
      res.status(201).json({ user, token });
    } catch (err) {
      if (err instanceof WeakPasswordError) return res.status(400).json({ error: err.message });
      if (err instanceof EmailInUseError) return res.status(409).json({ error: err.message });
      throw err;
    }
  }),
);

authRouter.post(
  "/login",
  asyncHandler(async (req, res) => {
    const { email, password } = req.body ?? {};
    if (!isValidEmail(email) || typeof password !== "string") {
      return res.status(400).json({ error: "a valid email and password are required" });
    }

    try {
      const { user, token } = await login(email, password);
      res.json({ user, token });
    } catch (err) {
      if (err instanceof InvalidCredentialsError) return res.status(401).json({ error: err.message });
      throw err;
    }
  }),
);

authRouter.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await getUserById(req.userId!);
    // requireAuth already verified the token's signature, but the user row it names could have
    // been deleted since the token was issued — treat that as "no longer authenticated," not a
    // 500 on the downstream null-pointer.
    if (!user) return res.status(401).json({ error: "user no longer exists" });
    res.json(user);
  }),
);

authRouter.post(
  "/personal-access-tokens",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { label, expires_in_days } = req.body ?? {};
    if (!label || typeof label !== "string" || !label.trim()) {
      return res.status(400).json({ error: "a non-empty label is required" });
    }

    const expiresInDays = typeof expires_in_days === "number" && expires_in_days > 0 ? expires_in_days : undefined;
    const result = await createPAT({
      userId: req.userId!,
      label: label.trim(),
      expiresInDays,
    });
    res.status(201).json(result);
  }),
);

authRouter.get(
  "/personal-access-tokens",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tokens = await listPATs(req.userId!);
    res.json(tokens);
  }),
);

authRouter.delete(
  "/personal-access-tokens/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    const revoked = await revokePAT(req.userId!, req.params.id);
    if (!revoked) {
      return res.status(404).json({ error: "token not found or already revoked" });
    }
    res.status(204).end();
  }),
);
