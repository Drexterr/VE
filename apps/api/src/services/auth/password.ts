import bcrypt from "bcryptjs";

// bcryptjs, not the native `bcrypt` package — pure JS, so it doesn't need a native build step
// (node-gyp/Visual Studio build tools) to install, which matters for a Windows dev box. Cost 12
// is bcrypt's commonly recommended floor for new code as of 2026 (10 is the historical default).
const SALT_ROUNDS = 12;
const MIN_PASSWORD_LENGTH = 8;

export class WeakPasswordError extends Error {}

export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new WeakPasswordError(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}
