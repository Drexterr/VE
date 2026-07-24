"use client";

import { useEffect, useState } from "react";
import { api, type Media, type Preset, type Project, type RenderJob } from "@/lib/api-client";

// Phase 0 scope only (ROADMAP.md): upload clips, apply a preset, watch ingest status, kick off
// a render. No prompt bar or timeline UI yet — those are Phase 1's agent loop + manual editor.
export default function Home() {
  const [userId, setUserId] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const [media, setMedia] = useState<Media[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [render, setRender] = useState<RenderJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUserId(localStorage.getItem("dev_user_id") ?? "");
    api.listPresets().then(setPresets).catch(() => {});
  }, []);

  useEffect(() => {
    if (!project) return;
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
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleRender() {
    if (!project) return;
    setError(null);
    try {
      setRender(await api.createRender(project.id));
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="min-h-screen bg-zinc-50 p-8 font-sans dark:bg-black dark:text-zinc-50">
      <main className="mx-auto flex max-w-2xl flex-col gap-6">
        <h1 className="text-2xl font-semibold">Reels AI Editor — Phase 0</h1>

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
              <button
                className="rounded bg-black px-4 py-2 text-white disabled:opacity-40 dark:bg-white dark:text-black"
                onClick={handleRender}
              >
                Render current EDL
              </button>
              {render && (
                <p className="mt-2 text-sm">
                  Render {render.id}: <span className="font-mono">{render.status}</span>
                  {render.download_url && (
                    <>
                      {" — "}
                      <a className="underline" href={render.download_url}>
                        download
                      </a>
                    </>
                  )}
                  {render.error_msg && <span className="text-red-500"> ({render.error_msg})</span>}
                </p>
              )}
              {error?.includes("402") && (
                <p className="mt-1 text-sm text-amber-600">Insufficient credits — see credits_ledger (ADR-008).</p>
              )}
            </div>
          </>
        )}

        {error && <p className="text-sm text-red-500">{error}</p>}
      </main>
    </div>
  );
}
