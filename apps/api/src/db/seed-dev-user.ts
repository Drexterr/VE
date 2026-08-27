import { pool } from "./pool.js";
import { hashPassword } from "../services/auth/password.js";
import { signAccessToken } from "../services/auth/tokens.js";

// Convenience for local dev — mints (or reuses) one fixed dev account so the upload/edit/render
// flow can be exercised without going through the signup UI every time. Not a substitute for
// real signup (POST /auth/signup) — this is a dev-only shortcut, per ADR-017.
const DEV_EMAIL = "dev@local.test";
const DEV_PASSWORD = "dev-password-123"; // dev-only fixture; never reused for a real account

async function main() {
  const existing = await pool.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [DEV_EMAIL]);
  let userId: string;
  if (existing.rows[0]) {
    userId = existing.rows[0].id;
  } else {
    const passwordHash = await hashPassword(DEV_PASSWORD);
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, $2, 1000) RETURNING id",
      [DEV_EMAIL, passwordHash],
    );
    userId = rows[0].id;
  }

  console.log(`user_id: ${userId}`);
  console.log(`email:   ${DEV_EMAIL}`);
  console.log(`password: ${DEV_PASSWORD}`);
  console.log(`token:   ${signAccessToken(userId)}`);
  console.log("\nLog in at the web app with the email/password above, or POST /auth/login directly.");

  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
