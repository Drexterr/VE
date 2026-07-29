"use client";

import type { EDL, Operation } from "@reels/edl-schema";
import { useEffect, useState } from "react";
import { Timeline } from "@/components/timeline/Timeline";
import {
  api,
  type AgentEditResult,
  type Media,
  type Preset,
  type Project,
  type PublishJob,
  type ReferenceProfile,
  type RenderJob,
} from "@/lib/api-client";
import { formatBytes, formatDurationSec, formatMs } from "@/lib/format";

// Phase 0 (ROADMAP.md): upload clips, apply a preset, watch ingest status, kick off a render.
// Phase 1 adds the prompt bar (agent tool-calling loop) and the Timeline component below —
// move/trim/split/delete, all going through the same PATCH /projects/:id/edl path as the agent
// (ADR-010). Waveform display and ripple/roll trim modes are explicitly deferred (see
// components/timeline/Timeline.tsx and ROADMAP.md).
export default function Home() {
  const [userId, setUserId] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const [media, setMedia] = useState<Media[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [edl, setEdl] = useState<EDL | null>(null);
  const [render, setRender] = useState<RenderJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentResult, setAgentResult] = useState<AgentEditResult | null>(null);
  const [referenceUrl, setReferenceUrl] = useState("");
  const [referenceBusy, setReferenceBusy] = useState(false);
  const [referenceProfiles, setReferenceProfiles] = useState<ReferenceProfile[]>([]);
  const [selectedReferenceProfileId, setSelectedReferenceProfileId] = useState<string | null>(null);
  const [instagramConnected, setInstagramConnected] = useState<"unknown" | "connected" | "error">("unknown");
  const [publishJob, setPublishJob] = useState<PublishJob | null>(null);
  const [publishCaption, setPublishCaption] = useState("");

  useEffect(() => {
    setUserId(localStorage.getItem("dev_user_id") ?? "");
    api.listPresets().then(setPresets).catch(() => {});

    // Phase 4: GET /auth/instagram/callback redirects back here with one of these params.
    const params = new URLSearchParams(window.location.search);
    if (params.has("instagram_connected")) setInstagramConnected("connected");
    if (params.has("instagram_connect_error")) setInstagramConnected("error");
    if (params.has("instagram_connected") || params.has("instagram_connect_error")) {
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (!project) return;
    api.getEDL(project.id).then(setEdl).catch(() => {});
    api.listReferenceProfiles(project.id).then(setReferenceProfiles).catch(() => {});
    const interval = setInterval(() => {
      api.listMedia(project.id).then(setMedia).catch(() => {});
    }, 2000);
    return () => clearInterval(interval);
  }, [project]);

  useEffect(() => {
    if (!render || render.status === "completed" || render.status === "failed") return;
    const interval = setInterval(() => {
      api.getRender(render.id).then(setRender).catch(() => {});
    }, 2000);
    return () => clearInterval(interval);
  }, [render]);

  useEffect(() => {
    if (!publishJob || publishJob.status === "published" || publishJob.status === "failed") return;
    const interval = setInterval(() => {
      api.getPublishJob(publishJob.id).then(setPublishJob).catch(() => {});
    }, 2000);
    return () => clearInterval(interval);
  }, [publishJob]);

  async function handleCreateProject() {
    setError(null);
    try {
      const p = await api.createProject(userId, `Project ${new Date().toLocaleString()}`);
      setProject(p);
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleUpload(file: File) {
    if (!project) return;
    setError(null);
    try {
      const { upload_url, media_key } = await api.presign(project.id, file.name);
      await api.uploadFile(upload_url, file);
      await api.createMedia(project.id, media_key);
      setMedia(await api.listMedia(project.id));
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleApplyPreset(presetId: string) {
    if (!project) return;
    setError(null);
    try {
      await api.applyPreset(project.id, presetId);
      setEdl(await api.getEDL(project.id));
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleAgentEdit() {
    if (!project || !prompt.trim()) return;
    setError(null);
    setAgentBusy(true);
    try {
      const result = await api.runAgentEdit(project.id, prompt, selectedReferenceProfileId ?? undefined);
      setAgentResult(result);
      setEdl(result.edl);
      setPrompt("");
    } catch (e) {
      setError(String(e));
    } finally {
      setAgentBusy(false);
    }
  }

  // Phase 3 (ADR-002): pastes a reference link, analyzes it into a structural profile (never the
  // reference's actual content — see DECISIONS.md), and offers it as optional context for the
  // next agent request. Most real URLs are expected to fail closed (no official metadata route);
  // that's documented, correct behavior, not a bug.
  async function handleAnalyzeReference() {
    if (!project || !referenceUrl.trim()) return;
    setError(null);
    setReferenceBusy(true);
    try {
      const profile = await api.analyzeReference(project.id, referenceUrl.trim());
      setReferenceProfiles((prev) => [profile, ...prev]);
      if (profile.status === "ready") setSelectedReferenceProfileId(profile.id);
      setReferenceUrl("");
    } catch (e) {
      setError(String(e));
    } finally {
      setReferenceBusy(false);
    }
  }

  async function handleTimelineOperation(operation: Operation) {
    if (!project) return;
    setError(null);
    try {
      const result = await api.applyOperation(project.id, operation);
      setEdl(result.edl);
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleRender(preview: boolean) {
    if (!project) return;
    setError(null);
    try {
      setRender(await api.createRender(project.id, preview));
    } catch (e) {
      setError(String(e));
    }
  }

  // Phase 4 (SRD §9): only reachable once a render has actually completed — the route itself
  // also validates this (and the Reels duration cap, and the connection, and the rate limit)
  // server-side, this is just an early, friendlier check.
  async function handlePublish() {
    if (!project || !render || render.status !== "completed") return;
    setError(null);
    try {
      setPublishJob(await api.requestPublish(project.id, render.id, publishCaption || undefined));
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleUndo() {
    if (!project) return;
    setError(null);
    try {
      const history = await api.getHistory(project.id);
      if (history.length < 2) return; // nothing before the current version to go back to
      const result = await api.revert(project.id, history[history.length - 2].id);
      setEdl(result.edl as EDL);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="min-h-screen bg-zinc-50 p-8 font-sans dark:bg-black dark:text-zinc-50">
      <main className="mx-auto flex max-w-5xl flex-col gap-6">
        <h1 className="text-2xl font-semibold">Reels AI Editor</h1>

        {!project && (
          <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
            <label className="text-sm">
              Dev user id (run <code>npm run seed:dev-user --workspace apps/api</code> once to get one)
            </label>
            <input
              className="rounded border border-zinc-300 px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900"
              value={userId}
              onChange={(e) => {
                setUserId(e.target.value);
                localStorage.setItem("dev_user_id", e.target.value);
              }}
              placeholder="user id (uuid)"
            />
            <button
              className="rounded bg-black px-4 py-2 text-white disabled:opacity-40 dark:bg-white dark:text-black"
              disabled={!userId}
              onClick={handleCreateProject}
            >
              Create project
            </button>
          </div>
        )}

        {project && (
          <>
            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <p className="text-sm text-zinc-500">Project: {project.name} ({project.id})</p>
              <input
                type="file"
                accept="video/*"
                className="mt-3"
                onChange={(e) => e.target.files?.[0] && handleUpload(e.target.files[0])}
              />
            </div>

            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <h2 className="mb-2 font-medium">Media</h2>
              {media.length === 0 && <p className="text-sm text-zinc-500">No media uploaded yet.</p>}
              <ul className="flex flex-col gap-1">
                {media.map((m) => (
                  <li key={m.id} className="text-sm">
                    {m.storage_key} — <span className="font-mono">{m.status}</span>
                    {m.error_msg && <span className="text-red-500"> ({m.error_msg})</span>}
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <h2 className="mb-2 font-medium">Ask the agent</h2>
              <div className="flex gap-2">
                <input
                  className="flex-1 rounded border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAgentEdit()}
                  placeholder="e.g. cut this into a 15s hype reel with captions"
                  disabled={agentBusy}
                />
                <button
                  className="rounded bg-black px-4 py-2 text-sm text-white disabled:opacity-40 dark:bg-white dark:text-black"
                  onClick={handleAgentEdit}
                  disabled={agentBusy || !prompt.trim()}
                >
                  {agentBusy ? "Thinking…" : "Send"}
                </button>
              </div>
              {agentResult && (
                <div className="mt-3 flex flex-col gap-1 text-sm">
                  {agentResult.summary && <p className="italic text-zinc-600 dark:text-zinc-400">{agentResult.summary}</p>}
                  {agentResult.operations.length === 0 && (
                    <p className="text-zinc-500">The agent made no changes this turn.</p>
                  )}
                  {agentResult.operations.map((op, i) => (
                    <p key={i} className="text-zinc-600 dark:text-zinc-400">
                      <span className="font-mono text-xs">{op.tool}</span>
                      {op.reasoning && <span> — {op.reasoning}</span>}
                    </p>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <h2 className="mb-2 font-medium">Match a reference (Phase 3)</h2>
              <p className="mb-2 text-xs text-zinc-500">
                Paste a public reel/video link to extract its cut timing and pacing as a structural brief for the agent —
                never the reference&apos;s actual video or audio (see DECISIONS.md ADR-002). Most links will fail closed:
                official platform APIs rarely expose a raw downloadable video URL, and this never falls back to scraping.
              </p>
              <div className="flex gap-2">
                <input
                  className="flex-1 rounded border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                  value={referenceUrl}
                  onChange={(e) => setReferenceUrl(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAnalyzeReference()}
                  placeholder="https://instagram.com/reel/..."
                  disabled={referenceBusy}
                />
                <button
                  className="rounded border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900"
                  onClick={handleAnalyzeReference}
                  disabled={referenceBusy || !referenceUrl.trim()}
                >
                  {referenceBusy ? "Analyzing…" : "Analyze"}
                </button>
              </div>
              {referenceProfiles.length > 0 && (
                <ul className="mt-3 flex flex-col gap-1 text-sm">
                  {referenceProfiles.map((p) => (
                    <li key={p.id} className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="reference-profile"
                        checked={selectedReferenceProfileId === p.id}
                        disabled={p.status !== "ready"}
                        onChange={() => setSelectedReferenceProfileId(p.id)}
                      />
                      <span className="truncate text-zinc-600 dark:text-zinc-400">{p.source_url}</span>
                      <span className="font-mono text-xs">{p.status}</span>
                      {p.error_msg && <span className="text-xs text-red-500">{p.error_msg}</span>}
                    </li>
                  ))}
                  {selectedReferenceProfileId && (
                    <button
                      className="mt-1 w-fit text-xs text-zinc-500 underline"
                      onClick={() => setSelectedReferenceProfileId(null)}
                    >
                      Clear selection
                    </button>
                  )}
                </ul>
              )}
              {selectedReferenceProfileId && (
                <p className="mt-2 text-xs text-amber-600">
                  Selected — the next agent request below will use this structural profile as a brief.
                </p>
              )}
            </div>

            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <h2 className="mb-2 font-medium">Presets</h2>
              <div className="flex flex-wrap gap-2">
                {presets.map((p) => (
                  <button
                    key={p.id}
                    className="rounded border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
                    onClick={() => handleApplyPreset(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <h2 className="mb-2 font-medium">Timeline</h2>
              {edl ? (
                <Timeline
                  projectId={project.id}
                  edl={edl}
                  onOperation={handleTimelineOperation}
                  onEdlReplaced={() => api.getEDL(project.id).then(setEdl).catch(() => {})}
                />
              ) : (
                <p className="text-sm text-zinc-500">Loading…</p>
              )}
            </div>

            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <div className="flex gap-2">
                <button
                  className="rounded bg-black px-4 py-2 text-white disabled:opacity-40 dark:bg-white dark:text-black"
                  onClick={() => handleRender(false)}
                >
                  Render final
                </button>
                <button
                  className="rounded border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
                  onClick={() => handleRender(true)}
                >
                  Preview (cheaper, lower-res)
                </button>
                <button
                  className="rounded border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
                  onClick={handleUndo}
                >
                  Undo
                </button>
              </div>
              {render && (
                <div className="mt-2 flex flex-col gap-2 text-sm">
                  <p>
                    Render {render.id}: <span className="font-mono">{render.status}</span>
                    {render.export_settings?.preview && <span className="text-zinc-500"> (preview quality)</span>}
                    {render.error_msg && <span className="text-red-500"> ({render.error_msg})</span>}
                  </p>
                  {render.status === "completed" && render.download_url && (
                    <>
                      <video controls className="max-w-xs rounded border border-zinc-200 dark:border-zinc-800" src={render.download_url} />
                      <p className="text-xs text-zinc-500">
                        {render.duration_sec !== null && <span>{formatDurationSec(render.duration_sec)}</span>}
                        {render.file_size_bytes !== null && <span> · {formatBytes(render.file_size_bytes)}</span>}
                        {render.duration_ms !== null && <span> · rendered in {formatMs(render.duration_ms)}</span>}
                      </p>
                      <a className="w-fit text-sm underline" href={render.download_url} download>
                        Download
                      </a>
                    </>
                  )}
                </div>
              )}
              {error?.includes("402") && (
                <p className="mt-1 text-sm text-amber-600">Insufficient credits — see credits_ledger (ADR-008).</p>
              )}
            </div>

            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <h2 className="mb-2 font-medium">Publish to Instagram (Phase 4)</h2>
              <p className="mb-2 text-xs text-zinc-500">
                Requires a Meta Developer App cleared through App Review (SRD §9) — not something this environment has;
                the connect/publish flow below is real but will only work end-to-end against real Meta credentials.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  className="rounded border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
                  href={api.instagramConnectUrl(project.user_id)}
                >
                  Connect Instagram
                </a>
                {instagramConnected === "connected" && <span className="text-xs text-emerald-600">Connected</span>}
                {instagramConnected === "error" && <span className="text-xs text-red-500">Connection failed</span>}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  className="flex-1 rounded border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                  value={publishCaption}
                  onChange={(e) => setPublishCaption(e.target.value)}
                  placeholder="Caption (optional)"
                />
                <button
                  className="rounded border border-zinc-300 px-4 py-2 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900"
                  onClick={handlePublish}
                  disabled={!render || render.status !== "completed"}
                >
                  Publish
                </button>
              </div>
              {!render && <p className="mt-1 text-xs text-zinc-500">Render final first — publishing needs a completed render.</p>}
              {publishJob && (
                <p className="mt-2 text-sm">
                  Publish {publishJob.id}: <span className="font-mono">{publishJob.status}</span>
                  {publishJob.ig_media_id && <span> — IG media id: {publishJob.ig_media_id}</span>}
                  {publishJob.error_msg && <span className="text-red-500"> ({publishJob.error_msg})</span>}
                </p>
              )}
            </div>
          </>
        )}

        {error && <p className="text-sm text-red-500">{error}</p>}
      </main>
    </div>
  );
}
