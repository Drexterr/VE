import { pool } from "./pool.js";

// Auth isn't in Phase 0 scope (see ROADMAP.md) — this just gets local dev unblocked with a
// single fixed user so the upload/edit/render flow can be exercised end-to-end.
const DEV_EMAIL = "dev@local.test";

async function main() {
  const existing = await pool.query("SELECT id FROM users WHERE email = $1", [DEV_EMAIL]);
  if (existing.rows[0]) {
    console.log(existing.rows[0].id);
    await pool.end();
    return;
  }
  const { rows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'dev', 1000) RETURNING id",
    [DEV_EMAIL],
  );
  console.log(rows[0].id);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
