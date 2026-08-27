import { createUser, getUserByEmailWithPasswordHash, type UserRow } from "../../repositories/users.js";
import { hashPassword, verifyPassword, WeakPasswordError } from "./password.js";
import { signAccessToken } from "./tokens.js";

export { WeakPasswordError };
export class EmailInUseError extends Error {}
export class InvalidCredentialsError extends Error {}

type AuthResult = { user: UserRow; token: string };

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code: unknown }).code === "23505";
}

export async function signup(email: string, password: string): Promise<AuthResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await hashPassword(password); // throws WeakPasswordError before any DB write

  let user: UserRow;
  try {
    user = await createUser(normalizedEmail, passwordHash);
  } catch (err) {
    if (isPgUniqueViolation(err)) throw new EmailInUseError("an account with this email already exists");
    throw err;
  }

  return { user, token: signAccessToken(user.id) };
}

export async function login(email: string, password: string): Promise<AuthResult> {
  const normalizedEmail = email.trim().toLowerCase();
  const row = await getUserByEmailWithPasswordHash(normalizedEmail);
  // Same InvalidCredentialsError for "no such user" and "wrong password" — a distinct "no such
  // user" error lets an attacker enumerate which emails have accounts.
  if (!row) throw new InvalidCredentialsError("invalid email or password");

  const valid = await verifyPassword(password, row.password_hash);
  if (!valid) throw new InvalidCredentialsError("invalid email or password");

  const { password_hash: _password_hash, ...user } = row;
  return { user, token: signAccessToken(user.id) };
}
