/**
 * Real end-to-end demo: spawns the ACTUAL compiled `apps/mcp-server` binary as a real child
 * process over real stdio (StdioClientTransport — not the InMemoryTransport substitute
 * mcp-transport.test.ts uses), connects a real MCP Client to it, and drives it to build and
 * render an actual short video, against the real running apps/api server + a real render worker.
 *
 * Prerequisites: docker compose up -d, apps/api's server running (npm run dev / node --import
 * tsx src/server.ts), a render worker running (npm run dev:render-worker), apps/mcp-server built
 * (npm run build --workspace apps/mcp-server).
 *
 * Usage: tsx src/scripts/demo-mcp-create-content.ts
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { pool } from "../db/pool.js";
import { createPAT } from "../services/auth/pat.js";
import { createProjectWithDefaultTimeline } from "../services/projects/create.js";
import { presignDownload, uploadFile } from "../services/storage.js";

const API_URL = process.env.API_URL ?? "http://localhost:4000";
const mcpServerEntry = fileURLToPath(new URL("../../../mcp-server/dist/index.js", import.meta.url));

function logStep(label: string) {
  console.log(`\n=== ${label} ===`);
}

async function main() {
  logStep("Seeding a real user, project, PAT, and a real source video in MinIO");
  const { rows: userRows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'demo', 1000) RETURNING id",
    [`mcp-demo-${randomUUID()}@test.local`],
  );
  const userId = userRows[0].id;
  const project = await createProjectWithDefaultTimeline(userId, "MCP-driven demo Reel");
  const { token: pat } = await createPAT({ userId, label: "demo script" });

  const tmpDir = mkdtempSync(join(tmpdir(), "mcp-demo-"));
  const sourcePath = join(tmpDir, "source.mp4");
  execFileSync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:duration=4:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=523:duration=4",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    sourcePath,
  ], { stdio: "pipe" });

  const mediaKey = `mcp-demo/${randomUUID()}.mp4`;
  await uploadFile(mediaKey, sourcePath);
  const { rows: mediaRows } = await pool.query<{ id: string }>(
    "INSERT INTO media (project_id, storage_key, duration_sec, status) VALUES ($1, $2, 4, 'ready') RETURNING id",
    [project.id, mediaKey],
  );
  const mediaId = mediaRows[0].id;
  console.log(`User: ${userId}\nProject: ${project.id} ("${project.name}")\nMedia: ${mediaId} (${mediaKey})`);

  logStep("Spawning the REAL apps/mcp-server binary over real stdio (a genuine child process)");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpServerEntry, "--url", API_URL, "--token", pat],
  });
  const client = new Client({ name: "demo-script", version: "0.0.0" });
  await client.connect(transport);
  console.log("Connected. Listing the real tool surface the server exposes:");
  const { tools } = await client.listTools();
  console.log(`  ${tools.length} tools available (e.g. ${tools.slice(0, 5).map((t) => t.name).join(", ")}, ...)`);

  logStep("Driving the actual edit via MCP tool calls");
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
    if (result.isError) throw new Error(`${name} failed: ${text}`);
    console.log(`  ${name}(${JSON.stringify(args).slice(0, 90)}...) -> ok`);
    return text;
  }

  await call("use_project", { project_id: project.id });

  await call("add_clip_to_timeline", {
    reasoning: "Adding the uploaded source clip as the base of the Reel",
    track_id: "video-1",
    clip: { id: "clip-main", media_id: mediaId, in_point_sec: 0, out_point_sec: 4, start_time_sec: 0, effects: [], keyframes: [] },
  });

  await call("apply_effect", {
    reasoning: "A subtle vignette gives the raw test footage a more finished, intentional look",
    clip_id: "clip-main",
    effect: { type: "vignette", amount: 0.4 },
  });

  await call("add_text_overlay", {
    reasoning: "Every Reel needs a hook caption up top",
    track_id: "caption-1",
    clip: {
      id: "hook-caption",
      media_id: null,
      in_point_sec: 0,
      out_point_sec: 4,
      start_time_sec: 0,
      effects: [],
      keyframes: [],
      text: { text: "Made via MCP — Claude driving the editor directly", style_preset: "bold_pop_on" },
    },
  });

  logStep("Rendering the final output");
  const renderText = await call("render_final", {});
  const renderJob = JSON.parse(renderText);
  console.log(`  render job: ${renderJob.id} (status: ${renderJob.status})`);

  const deadline = Date.now() + 60_000;
  let finalStatus = renderJob;
  while (Date.now() < deadline) {
    const statusText = (
      (await client.callTool({ name: "get_render_status", arguments: { render_id: renderJob.id } })).content as Array<{ text: string }>
    )[0].text;
    finalStatus = JSON.parse(statusText);
    if (finalStatus.status === "completed" || finalStatus.status === "failed") break;
    console.log(`  ...${finalStatus.status} (${finalStatus.progress ?? 0}%, stage: ${finalStatus.stage ?? "n/a"})`);
    await new Promise((r) => setTimeout(r, 1500));
  }

  console.log(`\nFinal render status: ${finalStatus.status}`);
  if (finalStatus.status === "failed") {
    console.log(`Error: ${finalStatus.error_msg}`);
  } else if (finalStatus.status === "completed") {
    console.log(`Duration: ${finalStatus.duration_sec}s, size: ${finalStatus.file_size_bytes} bytes`);
    const downloadUrl = await presignDownload(finalStatus.output_key, "mcp-demo-reel.mp4");
    const outPath = join(tmpDir, "mcp-demo-reel.mp4");
    const res = await fetch(downloadUrl);
    const buf = Buffer.from(await res.arrayBuffer());
    (await import("node:fs")).writeFileSync(outPath, buf);
    console.log(`Downloaded rendered output to: ${outPath}`);
  }

  logStep("The real audit trail this run produced (edl_operations, actor='mcp')");
  const { rows: ops } = await pool.query(
    "SELECT tool, actor, reasoning FROM edl_operations WHERE project_id = $1 ORDER BY created_at",
    [project.id],
  );
  for (const op of ops) console.log(`  [${op.actor}] ${op.tool} — ${op.reasoning}`);

  await client.close();
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
