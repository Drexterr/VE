import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server as HttpServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createReelsMcpServer } from "@reels/mcp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { pool } from "./db/pool.js";
import { createPAT } from "./services/auth/pat.js";
import { createProjectWithDefaultTimeline } from "./services/projects/create.js";

/**
 * Real end-to-end MCP transport test (ADR-026 follow-up). Every other test touching
 * apps/mcp-server (server.test.ts) mocks `global.fetch` — nothing anywhere had ever connected a
 * real MCP client to a real running MCP server, talking to the real apps/api HTTP server and a
 * real Postgres. TESTING.md's Priority 10 section used to (falsely) claim exactly this kind of
 * coverage already existed; this closes that gap for real.
 *
 * `InMemoryTransport.createLinkedPair()` is the MCP SDK's own recommended way to test a
 * client/server pair in-process — it exercises the identical JSON-RPC framing, tool-schema
 * validation, and dispatch logic a real stdio transport would, just without literally spawning a
 * child process and piping bytes through stdin/stdout. That byte-carrier is the SDK's own
 * well-tested code, not anything this project wrote — this test's job is to prove the tool
 * surface, validation, and attribution `apps/mcp-server` itself is responsible for actually work
 * against a live API + DB, not to re-prove stdio framing.
 */

let app: ReturnType<typeof createApp>;
let httpServer: HttpServer;
let baseUrl: string;

beforeAll(async () => {
  app = createApp();
  httpServer = app.listen(0);
  await new Promise<void>((resolve) => httpServer.once("listening", resolve));
  const { port } = httpServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await pool.end();
});

async function seedUserProjectAndPat(): Promise<{ userId: string; projectId: string; pat: string }> {
  const { rows: userRows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'x', 1000) RETURNING id",
    [`${randomUUID()}@test.local`],
  );
  const userId = userRows[0].id;
  const project = await createProjectWithDefaultTimeline(userId, "mcp-transport-e2e");
  const { token } = await createPAT({ userId, label: "e2e-test" });
  return { userId, projectId: project.id, pat: token };
}

async function connectedClient(pat: string): Promise<Client> {
  const { server: mcpServer } = createReelsMcpServer({ apiBaseUrl: baseUrl, pat });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

describe("MCP transport — real client, real server, real API, real DB (ADR-026)", () => {
  it("lists the real, schema-generated tool surface", async () => {
    const { pat } = await seedUserProjectAndPat();
    const client = await connectedClient(pat);

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);

    // update_clip_text was added mid-session, after the original hand-duplicated tool list was
    // written — it would be silently missing here if mutation.ts still hand-duplicated schemas
    // instead of generating from OperationSchema. Present here is proof the generation is real.
    for (const expected of ["add_track", "apply_effect", "update_clip_text", "list_projects", "render_preview", "cancel_render"]) {
      expect(names).toContain(expected);
    }
  });

  it("use_project then a real mutation applies through the real validated path, attributed actor='mcp'", async () => {
    const { projectId, pat } = await seedUserProjectAndPat();
    const client = await connectedClient(pat);

    const useResult = await client.callTool({ name: "use_project", arguments: { project_id: projectId } });
    expect(useResult.isError).toBeFalsy();

    const trackId = `mcp-track-${randomUUID()}`;
    const callResult = await client.callTool({
      name: "add_track",
      arguments: { track_id: trackId, kind: "video", reasoning: "adding an overlay track via MCP" },
    });
    expect(callResult.isError).toBeFalsy();

    const { rows: edlRows } = await pool.query(
      "SELECT edl FROM edl_versions WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1",
      [projectId],
    );
    const tracks = edlRows[0].edl.tracks as Array<{ id: string }>;
    expect(tracks.some((t) => t.id === trackId)).toBe(true);

    const { rows: opRows } = await pool.query(
      "SELECT actor, reasoning FROM edl_operations WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1",
      [projectId],
    );
    expect(opRows[0].actor).toBe("mcp");
    expect(opRows[0].reasoning).toBe("adding an overlay track via MCP");
  });

  it("rejects a mutating call missing reasoning at the protocol layer, before performOperation ever runs", async () => {
    const { projectId, pat } = await seedUserProjectAndPat();
    const client = await connectedClient(pat);
    await client.callTool({ name: "use_project", arguments: { project_id: projectId } });

    const { rows: before } = await pool.query("SELECT id FROM edl_operations WHERE project_id = $1", [projectId]);

    // The MCP SDK's Client surfaces a protocol-level validation error (McpError, thrown
    // server-side against the registered zod raw shape) as a resolved isError:true result, not
    // a rejected promise — confirmed by actually running this against the real SDK rather than
    // assumed from reading the server-side throw.
    const result = await client.callTool({ name: "add_track", arguments: { track_id: "no-reasoning", kind: "video" } });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toContain("reasoning");

    const { rows: after } = await pool.query("SELECT id FROM edl_operations WHERE project_id = $1", [projectId]);
    expect(after).toHaveLength(before.length); // the McpError fired before the HTTP call was ever made
  });

  it("a real MCP session authenticated as one user cannot reach another user's project", async () => {
    const owner = await seedUserProjectAndPat();
    const attacker = await seedUserProjectAndPat();
    const client = await connectedClient(attacker.pat);

    // createProjectWithDefaultTimeline already wrote one real edl_operations row
    // (tool: "init_project") during provisioning — the count below has to account for that
    // rather than assume a fresh project starts at zero.
    const { rows: before } = await pool.query("SELECT id FROM edl_operations WHERE project_id = $1", [owner.projectId]);

    const result = await client.callTool({ name: "use_project", arguments: { project_id: owner.projectId } });
    expect(result.isError).toBe(true);

    // The session must never have actually become scoped to the owner's project — a follow-up
    // call with no explicit project_id has to fail with "no project selected," not silently
    // succeed against the owner's timeline.
    const followUp = await client.callTool({
      name: "add_track",
      arguments: { track_id: "should-not-exist", kind: "video", reasoning: "x" },
    });
    expect(followUp.isError).toBe(true);
    expect((followUp.content as Array<{ text: string }>)[0].text).toContain("No project selected");

    const { rows: after } = await pool.query("SELECT id FROM edl_operations WHERE project_id = $1", [owner.projectId]);
    expect(after).toHaveLength(before.length); // no new row from the attacker's follow-up call
  });

  it("render lifecycle tools (render_preview, get_render_status, cancel_render) work over the real MCP transport", async () => {
    const { projectId, pat } = await seedUserProjectAndPat();
    const client = await connectedClient(pat);
    await client.callTool({ name: "use_project", arguments: { project_id: projectId } });

    const previewResult = await client.callTool({ name: "render_preview", arguments: {} });
    expect(previewResult.isError).toBeFalsy();
    const previewJob = JSON.parse((previewResult.content as Array<{ text: string }>)[0].text);
    expect(previewJob.status).toBe("queued");

    const { rows } = await pool.query("SELECT status FROM render_jobs WHERE id = $1", [previewJob.id]);
    expect(rows[0].status).toBe("queued"); // real row, created by the real create-job service

    const statusResult = await client.callTool({ name: "get_render_status", arguments: { render_id: previewJob.id } });
    const statusBody = JSON.parse((statusResult.content as Array<{ text: string }>)[0].text);
    expect(statusBody.id).toBe(previewJob.id);

    const cancelResult = await client.callTool({ name: "cancel_render", arguments: { render_id: previewJob.id } });
    expect(cancelResult.isError).toBeFalsy();
    const { rows: afterCancel } = await pool.query("SELECT cancel_requested FROM render_jobs WHERE id = $1", [previewJob.id]);
    expect(afterCancel[0].cancel_requested).toBe(true);
  });
});
