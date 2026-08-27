"use client";

import type { EDL, Operation } from "@reels/edl-schema";
import { useEffect, useState } from "react";
import { Timeline } from "@/components/timeline/Timeline";
import { Button, Card, Input, SectionHeader, StatusBadge } from "@/components/ui/primitives";
import {
  AlertCircleIcon,
  DownloadIcon,
  FilmIcon,
  ImageIcon,
  InstagramIcon,
  LayersIcon,
  LinkIcon,
  PlayIcon,
  ScissorsIcon,
  SparklesIcon,
  UndoIcon,
  UploadIcon,
  XCircleIcon,
} from "@/components/ui/icons";
import {
  api,
  type AgentEditResult,
  type Media,
  type Preset,
  type Project,
  type PublishJob,
  type ReferenceProfile,
  type RenderJob,
  type User,
} from "@/lib/api-client";
import { clearToken, getToken, setToken } from "@/lib/auth";
import { formatBytes, formatDurationSec, formatMs, mediaDisplayName, shortId } from "@/lib/format";

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif", "bmp", "tiff"]);
function isImageMedia(storageKey: string): boolean {
  const ext = storageKey.split(".").pop()?.toLowerCase();
  return !!ext && IMAGE_EXTENSIONS.has(ext);
}

// Phase 0 (ROADMAP.md): upload clips, apply a preset, watch ingest status, kick off a render.
// Phase 1 adds the prompt bar (agent tool-calling loop) and the Timeline component below —
// move/trim/split/delete, all going through the same PATCH /projects/:id/edl path as the agent
// (ADR-010). Waveform display and ripple/roll trim modes are explicitly deferred (see
// components/timeline/Timeline.tsx and ROADMAP.md).
export default function Home() {
  // ADR-017: auth replaced the old "paste your dev user id" flow — a real session (user +
  // bearer token) is required before any project data loads. `authChecked` distinguishes "we
  // haven't looked yet" from "we looked and there's no valid session," so the login form
  // doesn't flash before a stored token has had a chance to be validated against GET /auth/me.
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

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
    const token = getToken();
    // Both branches route through the same .finally() rather than calling setAuthChecked(true)
    // synchronously in the no-token branch — react-hooks/set-state-in-effect flags a direct
    // synchronous setState call in an effect body even for a one-time init like this.
    const check = token ? api.me().then(setUser).catch(() => {}) : Promise.resolve();
    check.finally(() => setAuthChecked(true));

    // Phase 4: GET /auth/instagram/callback redirects back here with one of these params.
    // Deferred a tick (react-hooks/set-state-in-effect: no synchronous setState in an effect
    // body) — same reasoning as the auth check above.
    queueMicrotask(() => {
      const params = new URLSearchParams(window.location.search);
      if (params.has("instagram_connected")) setInstagramConnected("connected");
      if (params.has("instagram_connect_error")) setInstagramConnected("error");
      if (params.has("instagram_connected") || params.has("instagram_connect_error")) {
        window.history.replaceState({}, "", window.location.pathname);
      }
    });
  }, []);

  useEffect(() => {
    if (!user) return;
    api.listPresets().then(setPresets).catch(() => {});
  }, [user]);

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
    if (!render || render.status === "completed" || render.status === "failed" || render.status === "cancelled") return;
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

  async function handleAuthSubmit() {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const { user: loggedInUser, token } = authMode === "signup" ? await api.signup(authEmail, authPassword) : await api.login(authEmail, authPassword);
      setToken(token);
      setUser(loggedInUser);
      setAuthPassword("");
    } catch (e) {
      setAuthError(String(e));
    } finally {
      setAuthBusy(false);
    }
  }

  function handleLogout() {
    clearToken();
    setUser(null);
    setProject(null);
  }

  async function handleCreateProject() {
    setError(null);
    try {
      const p = await api.createProject(`Project ${new Date().toLocaleString()}`);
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

  // ADR-024: a 202 here means the flag is raised, not that the render has actually stopped —
  // the existing polling effect above keeps refreshing `render` until the worker finalizes it
  // (status flips to "cancelled"), so this just reflects cancel_requested immediately for
  // instant UI feedback ("cancelling...") rather than waiting for the next poll tick.
  async function handleCancelRender() {
    if (!render) return;
    setError(null);
    try {
      setRender(await api.cancelRender(render.id));
    } catch (e) {
      setError(String(e));
    }
  }

  // A fresh, separately-credited attempt — not a free redo (the failed attempt's credits were
  // already refunded when it failed). Reuses the same render_jobs id, so the polling effect
  // above picks it straight back up.
  async function handleRetryRender() {
    if (!render) return;
    setError(null);
    try {
      setRender(await api.retryRender(render.id));
    } catch (e) {
      setError(String(e));
    }
  }

  // Fetches the OAuth URL via the normal authenticated request() path, then does the top-level
  // navigation itself — a bearer token can't ride along on a plain <a href> click, and putting
  // it in a query string instead would leak it into the URL/browser history (see the route's
  // own comment in apps/api/src/routes/publish.ts).
  async function handleConnectInstagram() {
    setError(null);
    try {
      const { url } = await api.getInstagramConnectUrl();
      window.location.href = url;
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
    <div className="min-h-screen bg-gray-50">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <SparklesIcon className="h-4.5 w-4.5" />
            </div>
            <span className="text-base font-semibold text-gray-900">Reels AI Editor</span>
          </div>
          <div className="flex items-center gap-3">
            {project && (
              <div className="flex items-center gap-2 rounded-full border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs text-gray-500">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <span className="font-medium text-gray-700">{project.name}</span>
                <span className="text-gray-300">·</span>
                <span className="font-mono">{shortId(project.id)}</span>
              </div>
            )}
            {user && (
              <div className="flex items-center gap-2 text-xs text-gray-500">
                <span>{user.email}</span>
                <Button variant="ghost" size="sm" onClick={handleLogout}>
                  Log out
                </Button>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-8">
        {authChecked && !user && (
          <div className="mx-auto max-w-md">
            <Card className="p-6">
              <SectionHeader
                icon={<FilmIcon className="h-4 w-4" />}
                title={authMode === "login" ? "Log in" : "Create an account"}
                subtitle={authMode === "login" ? "Log in to open your projects." : "Sign up to start a new project."}
              />
              <div className="flex flex-col gap-2">
                <Input
                  type="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="you@example.com"
                  disabled={authBusy}
                />
                <Input
                  type="password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAuthSubmit()}
                  placeholder={authMode === "signup" ? "password (min. 8 characters)" : "password"}
                  disabled={authBusy}
                />
              </div>
              <Button
                variant="primary"
                className="mt-3 w-full"
                disabled={!authEmail.trim() || !authPassword.trim()}
                loading={authBusy}
                onClick={handleAuthSubmit}
              >
                {authMode === "login" ? "Log in" : "Sign up"}
              </Button>
              <button
                className="mt-3 w-full text-center text-xs text-gray-500 underline"
                onClick={() => {
                  setAuthMode(authMode === "login" ? "signup" : "login");
                  setAuthError(null);
                }}
              >
                {authMode === "login" ? "Need an account? Sign up" : "Already have an account? Log in"}
              </button>
              {authError && (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-red-600">
                  <AlertCircleIcon className="h-3.5 w-3.5 shrink-0" />
                  {authError}
                </p>
              )}
            </Card>
          </div>
        )}

        {user && !project && (
          <div className="mx-auto max-w-md">
            <Card className="p-6">
              <SectionHeader icon={<FilmIcon className="h-4 w-4" />} title="Start a new project" subtitle={`Signed in as ${user.email}.`} />
              <Button variant="primary" className="w-full" onClick={handleCreateProject}>
                Create project
              </Button>
            </Card>
          </div>
        )}

        {user && project && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[360px_1fr] lg:items-start">
            <aside className="flex flex-col gap-6">
              <Card className="p-5">
                <SectionHeader icon={<UploadIcon className="h-4 w-4" />} title="Media" />
                <label className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500">
                  <UploadIcon className="h-4 w-4" />
                  Upload video or photo
                  <input
                    type="file"
                    accept="video/*,image/*"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.[0]) handleUpload(e.target.files[0]);
                      e.target.value = ""; // allow re-selecting the same file after an upload
                    }}
                  />
                </label>
                <p className="mt-2 text-xs leading-relaxed text-gray-500">
                  Photos are converted into a short video clip (with a subtle zoom) so they work in the timeline just
                  like footage.
                </p>
                {media.length === 0 ? (
                  <p className="mt-4 text-center text-xs text-gray-400">No media uploaded yet.</p>
                ) : (
                  <ul className="mt-4 flex flex-col gap-2">
                    {media.map((m) => (
                      <li key={m.id} className="flex items-center gap-2.5 rounded-lg border border-gray-100 bg-gray-50 px-2.5 py-2">
                        {m.thumbnail_url ? (
                          // eslint-disable-next-line @next/next/no-img-element -- a presigned S3/MinIO URL, not a static asset next/image can optimize
                          <img
                            src={m.thumbnail_url}
                            alt=""
                            className="h-7 w-7 shrink-0 rounded-md object-cover ring-1 ring-gray-200"
                          />
                        ) : (
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white text-gray-400 ring-1 ring-gray-200">
                            {isImageMedia(m.storage_key) ? <ImageIcon className="h-3.5 w-3.5" /> : <FilmIcon className="h-3.5 w-3.5" />}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-gray-700">{mediaDisplayName(m.storage_key)}</p>
                          {m.error_msg && <p className="truncate text-[11px] text-red-500">{m.error_msg}</p>}
                        </div>
                        <StatusBadge status={m.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card className="p-5">
                <SectionHeader icon={<SparklesIcon className="h-4 w-4" />} title="Ask the agent" />
                <div className="flex gap-2">
                  <Input
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleAgentEdit()}
                    placeholder="e.g. cut this into a 15s hype reel with captions"
                    disabled={agentBusy}
                  />
                  <Button variant="primary" onClick={handleAgentEdit} loading={agentBusy} disabled={!prompt.trim()}>
                    {agentBusy ? "Thinking…" : "Send"}
                  </Button>
                </div>
                {agentResult && (
                  <div className="mt-3 flex flex-col gap-1.5 rounded-lg bg-indigo-50/60 p-3 text-xs">
                    {agentResult.summary && <p className="italic text-gray-700">{agentResult.summary}</p>}
                    {agentResult.operations.length === 0 && <p className="text-gray-500">The agent made no changes this turn.</p>}
                    {agentResult.operations.map((op, i) => (
                      <p key={i} className="text-gray-600">
                        <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-indigo-700 ring-1 ring-indigo-100">{op.tool}</span>
                        {op.reasoning && <span> — {op.reasoning}</span>}
                      </p>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="p-5">
                <SectionHeader
                  icon={<LinkIcon className="h-4 w-4" />}
                  title="Match a reference"
                  subtitle="Paste a public reel/video link to extract its cut timing and pacing as a structural brief for the agent — never the reference's actual video or audio. Most links fail closed: official platform APIs rarely expose a raw downloadable video URL, and this never falls back to scraping."
                />
                <div className="flex gap-2">
                  <Input
                    value={referenceUrl}
                    onChange={(e) => setReferenceUrl(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleAnalyzeReference()}
                    placeholder="https://instagram.com/reel/..."
                    disabled={referenceBusy}
                  />
                  <Button onClick={handleAnalyzeReference} loading={referenceBusy} disabled={!referenceUrl.trim()}>
                    {referenceBusy ? "Analyzing…" : "Analyze"}
                  </Button>
                </div>
                {referenceProfiles.length > 0 && (
                  <ul className="mt-3 flex flex-col gap-1.5">
                    {referenceProfiles.map((p) => (
                      <li key={p.id} className="flex items-center gap-2 rounded-lg border border-gray-100 bg-gray-50 px-2.5 py-1.5 text-xs">
                        <input
                          type="radio"
                          name="reference-profile"
                          checked={selectedReferenceProfileId === p.id}
                          disabled={p.status !== "ready"}
                          onChange={() => setSelectedReferenceProfileId(p.id)}
                          className="accent-indigo-600"
                        />
                        <span className="min-w-0 flex-1 truncate text-gray-600">{p.source_url}</span>
                        <StatusBadge status={p.status} />
                      </li>
                    ))}
                  </ul>
                )}
                {selectedReferenceProfileId && (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-700">
                    <span>Selected — the next agent request will use this as a brief.</span>
                    <button className="shrink-0 font-medium underline" onClick={() => setSelectedReferenceProfileId(null)}>
                      Clear
                    </button>
                  </div>
                )}
              </Card>

              <Card className="p-5">
                <SectionHeader icon={<LayersIcon className="h-4 w-4" />} title="Presets" />
                <div className="flex flex-wrap gap-2">
                  {presets.map((p) => (
                    <button
                      key={p.id}
                      className="rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700"
                      onClick={() => handleApplyPreset(p.id)}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              </Card>
            </aside>

            <div className="flex flex-col gap-6">
              <Card className="p-5">
                <SectionHeader icon={<ScissorsIcon className="h-4 w-4" />} title="Timeline" />
                {edl ? (
                  <Timeline
                    projectId={project.id}
                    edl={edl}
                    media={media}
                    onOperation={handleTimelineOperation}
                    onEdlReplaced={() => api.getEDL(project.id).then(setEdl).catch(() => {})}
                  />
                ) : (
                  <p className="text-sm text-gray-400">Loading…</p>
                )}
              </Card>

              <Card className="p-5">
                <SectionHeader icon={<PlayIcon className="h-4 w-4" />} title="Render & export" />
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" onClick={() => handleRender(false)}>
                    <PlayIcon className="h-3.5 w-3.5" />
                    Render final
                  </Button>
                  <Button onClick={() => handleRender(true)}>Preview (cheaper, lower-res)</Button>
                  <Button variant="ghost" onClick={handleUndo}>
                    <UndoIcon className="h-3.5 w-3.5" />
                    Undo
                  </Button>
                </div>
                {render && (
                  <div className="mt-4 flex flex-col gap-3 border-t border-gray-100 pt-4">
                    <div className="flex items-center gap-2 text-xs text-gray-500">
                      <span className="font-mono">{shortId(render.id)}</span>
                      <StatusBadge status={render.status} />
                      {render.export_settings?.preview && <span className="text-gray-400">preview quality</span>}
                      {render.error_msg && <span className="text-red-500">{render.error_msg}</span>}
                    </div>
                    {(render.status === "queued" || render.status === "processing") && (
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-gray-100">
                          <div
                            className="h-full rounded-full bg-indigo-500 transition-all"
                            style={{ width: `${render.progress}%` }}
                          />
                        </div>
                        <span className="shrink-0 text-[11px] text-gray-400">
                          {render.cancel_requested ? "cancelling…" : (render.stage ?? "starting").replace(/_/g, " ")}
                        </span>
                        <Button variant="ghost" size="sm" onClick={handleCancelRender} disabled={render.cancel_requested}>
                          <XCircleIcon className="h-3.5 w-3.5" />
                          Cancel
                        </Button>
                      </div>
                    )}
                    {render.status === "failed" && (
                      <Button variant="secondary" size="sm" onClick={handleRetryRender}>
                        <PlayIcon className="h-3.5 w-3.5" />
                        Retry (re-charges credits)
                      </Button>
                    )}
                    {render.status === "completed" && render.download_url && (
                      <>
                        <video
                          controls
                          className="max-w-xs rounded-lg border border-gray-200 shadow-sm"
                          src={render.download_url}
                        />
                        <p className="text-xs text-gray-500">
                          {render.duration_sec !== null && <span>{formatDurationSec(render.duration_sec)}</span>}
                          {render.file_size_bytes !== null && <span> · {formatBytes(render.file_size_bytes)}</span>}
                          {render.duration_ms !== null && <span> · rendered in {formatMs(render.duration_ms)}</span>}
                        </p>
                        <a href={render.download_url} download>
                          <Button variant="secondary" size="sm">
                            <DownloadIcon className="h-3.5 w-3.5" />
                            Download
                          </Button>
                        </a>
                      </>
                    )}
                  </div>
                )}
                {error?.includes("402") && (
                  <p className="mt-2 flex items-center gap-1.5 text-sm text-amber-600">
                    <AlertCircleIcon className="h-4 w-4 shrink-0" />
                    Insufficient credits — see credits_ledger (ADR-008).
                  </p>
                )}
              </Card>

              <Card className="p-5">
                <SectionHeader
                  icon={<InstagramIcon className="h-4 w-4" />}
                  title="Publish to Instagram"
                  subtitle="Requires a Meta Developer App cleared through App Review — not something this environment has; the connect/publish flow below is real but will only work end-to-end against real Meta credentials."
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" onClick={handleConnectInstagram}>
                    <InstagramIcon className="h-3.5 w-3.5" />
                    Connect Instagram
                  </Button>
                  {instagramConnected === "connected" && <StatusBadge status="ready" />}
                  {instagramConnected === "error" && <StatusBadge status="failed" />}
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Input value={publishCaption} onChange={(e) => setPublishCaption(e.target.value)} placeholder="Caption (optional)" />
                  <Button onClick={handlePublish} disabled={!render || render.status !== "completed"}>
                    Publish
                  </Button>
                </div>
                {!render && <p className="mt-2 text-xs text-gray-400">Render final first — publishing needs a completed render.</p>}
                {publishJob && (
                  <div className="mt-3 flex items-center gap-2 border-t border-gray-100 pt-3 text-xs text-gray-500">
                    <span className="font-mono">{shortId(publishJob.id)}</span>
                    <StatusBadge status={publishJob.status} />
                    {publishJob.ig_media_id && <span>IG media id: {publishJob.ig_media_id}</span>}
                    {publishJob.error_msg && <span className="text-red-500">{publishJob.error_msg}</span>}
                  </div>
                )}
              </Card>
            </div>
          </div>
        )}

        {error && (
          <div className="mt-6 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <AlertCircleIcon className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}
      </main>
    </div>
  );
}
