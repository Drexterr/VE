import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../db/pool.js";
import { buildInstagramOAuthUrl, completeInstagramConnect, InstagramConnectError } from "./connect.js";
import type { ConnectedAccount, ContainerStatus, ExchangedToken, InstagramClient } from "./instagram-client.js";

async function seedUser(): Promise<string> {
  const { rows } = await pool.query("INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', 0) RETURNING id", [
    `${randomUUID()}@test.local`,
  ]);
  return rows[0].id;
}

class FakeInstagramClient implements InstagramClient {
  constructor(private account: ConnectedAccount | null) {}
  async exchangeCodeForToken(): Promise<ExchangedToken> {
    return { accessToken: "fake-user-token", expiresInSec: 3600 };
  }
  async getConnectedAccount(): Promise<ConnectedAccount | null> {
    return this.account;
  }
  async createMediaContainer(): Promise<{ containerId: string }> {
    throw new Error("not used in these tests");
  }
  async getContainerStatus(): Promise<ContainerStatus> {
    throw new Error("not used in these tests");
  }
  async publishContainer(): Promise<{ igMediaId: string }> {
    throw new Error("not used in these tests");
  }
}

describe("buildInstagramOAuthUrl", () => {
  // ADR-017: the caller (routes/publish.ts) is responsible for passing an already-*signed*
  // state token (services/auth/tokens.ts's signOAuthState) — this function just plumbs whatever
  // string it's given into the `state` param, so this test uses an opaque string rather than a
  // real signed token to keep the two concerns (URL building vs. signing) tested separately.
  it("passes the given state token through and sets the required publish scope", () => {
    const url = new URL(buildInstagramOAuthUrl("signed-state-token"));
    expect(url.hostname).toBe("www.facebook.com");
    expect(url.searchParams.get("state")).toBe("signed-state-token");
    expect(url.searchParams.get("scope")).toContain("instagram_business_content_publish");
    expect(url.searchParams.get("response_type")).toBe("code");
  });
});

describe("completeInstagramConnect", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("stores the resolved account as an instagram_connections row", async () => {
    const userId = await seedUser();
    const client = new FakeInstagramClient({ igBusinessAccountId: "ig-1", igPageId: "page-1", pageAccessToken: "page-token" });

    const connection = await completeInstagramConnect({ code: "fake-code", userId, client });

    expect(connection.ig_business_account_id).toBe("ig-1");
    expect(connection.ig_page_id).toBe("page-1");
    expect(connection.access_token).toBe("page-token");

    const { rows } = await pool.query("SELECT * FROM instagram_connections WHERE user_id = $1", [userId]);
    expect(rows).toHaveLength(1);
  });

  it("throws InstagramConnectError when no eligible Business account is found (SRD §9)", async () => {
    const userId = await seedUser();
    const client = new FakeInstagramClient(null);

    await expect(completeInstagramConnect({ code: "fake-code", userId, client })).rejects.toBeInstanceOf(InstagramConnectError);

    const { rows } = await pool.query("SELECT * FROM instagram_connections WHERE user_id = $1", [userId]);
    expect(rows).toHaveLength(0);
  });

  it("upserts on reconnect rather than creating a second row for the same user", async () => {
    const userId = await seedUser();
    const client = new FakeInstagramClient({ igBusinessAccountId: "ig-1", igPageId: "page-1", pageAccessToken: "token-a" });
    await completeInstagramConnect({ code: "code-1", userId, client });

    const client2 = new FakeInstagramClient({ igBusinessAccountId: "ig-2", igPageId: "page-2", pageAccessToken: "token-b" });
    const second = await completeInstagramConnect({ code: "code-2", userId, client: client2 });

    expect(second.ig_business_account_id).toBe("ig-2");
    const { rows } = await pool.query("SELECT * FROM instagram_connections WHERE user_id = $1", [userId]);
    expect(rows).toHaveLength(1);
  });
});
