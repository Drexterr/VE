import { pool } from "../db/pool.js";

export type InstagramConnectionRow = {
  id: string;
  user_id: string;
  ig_business_account_id: string;
  ig_page_id: string;
  access_token: string;
  token_expires_at: string;
  created_at: string;
  updated_at: string;
};

const COLUMNS = "id, user_id, ig_business_account_id, ig_page_id, access_token, token_expires_at, created_at, updated_at";

export async function upsertInstagramConnection(params: {
  userId: string;
  igBusinessAccountId: string;
  igPageId: string;
  accessToken: string;
  tokenExpiresAt: Date;
}): Promise<InstagramConnectionRow> {
  const { rows } = await pool.query<InstagramConnectionRow>(
    `INSERT INTO instagram_connections (user_id, ig_business_account_id, ig_page_id, access_token, token_expires_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id) DO UPDATE SET
       ig_business_account_id = EXCLUDED.ig_business_account_id,
       ig_page_id = EXCLUDED.ig_page_id,
       access_token = EXCLUDED.access_token,
       token_expires_at = EXCLUDED.token_expires_at,
       updated_at = now()
     RETURNING ${COLUMNS}`,
    [params.userId, params.igBusinessAccountId, params.igPageId, params.accessToken, params.tokenExpiresAt],
  );
  return rows[0];
}

export async function getInstagramConnection(userId: string): Promise<InstagramConnectionRow | null> {
  const { rows } = await pool.query<InstagramConnectionRow>(`SELECT ${COLUMNS} FROM instagram_connections WHERE user_id = $1`, [
    userId,
  ]);
  return rows[0] ?? null;
}
