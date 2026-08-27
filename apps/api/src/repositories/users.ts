import { pool } from "../db/pool.js";

export type UserRow = {
  id: string;
  email: string;
  credits_balance: number;
  created_at: string;
};

// password_hash is deliberately never part of UserRow — nothing outside services/auth should
// ever see it, so there's no route that can accidentally serialize it into a JSON response.
type UserWithPasswordHash = UserRow & { password_hash: string };

export async function createUser(email: string, passwordHash: string): Promise<UserRow> {
  const { rows } = await pool.query<UserRow>(
    "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, credits_balance, created_at",
    [email, passwordHash],
  );
  return rows[0];
}

export async function getUserByEmailWithPasswordHash(email: string): Promise<UserWithPasswordHash | null> {
  const { rows } = await pool.query<UserWithPasswordHash>(
    "SELECT id, email, credits_balance, created_at, password_hash FROM users WHERE email = $1",
    [email],
  );
  return rows[0] ?? null;
}

export async function getUserById(id: string): Promise<UserRow | null> {
  const { rows } = await pool.query<UserRow>("SELECT id, email, credits_balance, created_at FROM users WHERE id = $1", [id]);
  return rows[0] ?? null;
}
