"use client";

import type { Clip, Easing, Keyframe, Operation } from "@reels/edl-schema";
import { useEffect, useState } from "react";
import { api, type AiCutout } from "@/lib/api-client";

// Phase 2 (ROADMAP.md): chroma key controls, the effect stack, keyframed animation, and AI
// background removal all render server-side (apps/api/src/services/render/*) but need a real UI
// to actually invoke them — this panel is that UI. Everything here goes through the exact same
// PATCH /projects/:id/edl operation path as the rest of the timeline (ADR-010), except AI cutout,
// which has its own paid/async endpoint (ADR-009) — see api-client.ts's requestAiCutout.

const EASINGS: Easing[] = ["linear", "ease_in", "ease_out", "ease_in_out"];
const KEYFRAME_PROPERTIES: Keyframe["property"][] = ["position_x", "position_y", "scale", "rotation", "opacity"];

function fieldClass() {
  return "rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100";
}

function buttonClass() {
  return "rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40";
}

export function ClipInspector({
  projectId,
  clip,
  label,
  playheadSec,
  onOperation,
  onCutoutRequested,
}: {
  projectId: string;
  clip: Clip;
  label: string;
  playheadSec: number;
  onOperation: (op: Operation) => Promise<void>;
  onCutoutRequested: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [cutout, setCutout] = useState<AiCutout | null>(null);

  const [keyColor, setKeyColor] = useState(clip.chroma_key?.key_color ?? "#00FF00");
  const [tolerance, setTolerance] = useState(clip.chroma_key?.tolerance ?? 0.35);
  const [edgeFeather, setEdgeFeather] = useState(clip.chroma_key?.edge_feather ?? 0.15);
  const [spillSuppression, setSpillSuppression] = useState(clip.chroma_key?.spill_suppression ?? 0.3);

  const [kfProperty, setKfProperty] = useState<Keyframe["property"]>("scale");
  const [kfValue, setKfValue] = useState(1);
  const [kfEasing, setKfEasing] = useState<Easing>("linear");

  const [cutoutBackground, setCutoutBackground] = useState<"transparent" | "color">("transparent");
  const [cutoutColor, setCutoutColor] = useState("#000000");

  useEffect(() => {
    let cancelled = false;
    api
      .getAiCutoutStatus(projectId, clip.id)
      .then((c) => !cancelled && setCutout(c))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId, clip.id]);

  // Poll while a cutout is in flight so the "matting…" status updates without a manual refresh.
  useEffect(() => {
    if (cutout?.status !== "pending") return;
    const interval = setInterval(() => {
      api
        .getAiCutoutStatus(projectId, clip.id)
        .then(setCutout)
        .catch(() => {});
    }, 3000);
    return () => clearInterval(interval);
  }, [cutout?.status, projectId, clip.id]);

  async function run(op: Operation) {
    setBusy(true);
    try {
      await onOperation(op);
    } finally {
      setBusy(false);
    }
  }

  async function handleRequestCutout() {
    setBusy(true);
    try {
      const result = await api.requestAiCutout(projectId, clip.id, {
        background_source: cutoutBackground,
        background_value: cutoutBackground === "color" ? cutoutColor : undefined,
      });
      setCutout(result.cutout);
      onCutoutRequested();
    } finally {
      setBusy(false);
    }
  }

  const isTextLikeClip = clip.text !== undefined;

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-gray-200 bg-gray-50/60 p-4 text-xs">
      <p className="font-semibold text-gray-800">Clip: {label}</p>

      {!isTextLikeClip && (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Chroma key</p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1">
              Color
              <input type="color" value={keyColor} onChange={(e) => setKeyColor(e.target.value)} className="h-6 w-8" />
            </label>
            <label className="flex items-center gap-1">
              Tolerance
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={tolerance}
                onChange={(e) => setTolerance(Number(e.target.value))}
              />
            </label>
            <label className="flex items-center gap-1">
              Feather
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={edgeFeather}
                onChange={(e) => setEdgeFeather(Number(e.target.value))}
              />
            </label>
            <label className="flex items-center gap-1">
              Despill
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={spillSuppression}
                onChange={(e) => setSpillSuppression(Number(e.target.value))}
              />
            </label>
            <button
              className={buttonClass()}
              disabled={busy}
              onClick={() =>
                run({
                  tool: "apply_chroma_key",
                  clip_id: clip.id,
                  settings: { key_color: keyColor, tolerance, edge_feather: edgeFeather, spill_suppression: spillSuppression },
                })
              }
            >
              Apply chroma key
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Effects</p>
        <div className="flex flex-wrap gap-2">
          <button className={buttonClass()} disabled={busy} onClick={() => run({ tool: "apply_effect", clip_id: clip.id, effect: { type: "blur", amount: 0.4 } })}>
            Blur
          </button>
          <button className={buttonClass()} disabled={busy} onClick={() => run({ tool: "apply_effect", clip_id: clip.id, effect: { type: "vignette", amount: 0.5 } })}>
            Vignette
          </button>
          <button
            className={buttonClass()}
            disabled={busy}
            onClick={() => run({ tool: "apply_effect", clip_id: clip.id, effect: { type: "duotone", color_a: "#1a1a2e", color_b: "#e94560" } })}
          >
            Duotone
          </button>
          <button
            className={buttonClass()}
            disabled={busy}
            onClick={() => run({ tool: "apply_effect", clip_id: clip.id, effect: { type: "freeze_frame", at_sec: Math.max(0, playheadSec - clip.start_time_sec) + clip.in_point_sec, duration_sec: 0.5 } })}
          >
            Freeze frame at playhead
          </button>
          {isTextLikeClip && (
            <button className={buttonClass()} disabled={busy} onClick={() => run({ tool: "apply_effect", clip_id: clip.id, effect: { type: "drop_shadow" } })}>
              Drop shadow
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Keyframe (at playhead, {playheadSec.toFixed(1)}s)</p>
        <div className="flex flex-wrap items-center gap-2">
          <select className={fieldClass()} value={kfProperty} onChange={(e) => setKfProperty(e.target.value as Keyframe["property"])}>
            {KEYFRAME_PROPERTIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <input
            className={`${fieldClass()} w-20`}
            type="number"
            step="0.01"
            value={kfValue}
            onChange={(e) => setKfValue(Number(e.target.value))}
          />
          <select className={fieldClass()} value={kfEasing} onChange={(e) => setKfEasing(e.target.value as Easing)}>
            {EASINGS.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
          <button
            className={buttonClass()}
            disabled={busy}
            onClick={() =>
              run({
                tool: "add_keyframe",
                clip_id: clip.id,
                keyframe: { property: kfProperty, time_sec: playheadSec, value: kfValue, easing: kfEasing },
              })
            }
          >
            Add keyframe
          </button>
        </div>
        {clip.keyframes.length > 0 && (
          <p className="text-gray-500">{clip.keyframes.length} keyframe(s) on this clip.</p>
        )}
      </div>

      {!isTextLikeClip && (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">AI background removal (separately credited, ADR-009)</p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className={fieldClass()}
              value={cutoutBackground}
              onChange={(e) => setCutoutBackground(e.target.value as "transparent" | "color")}
            >
              <option value="transparent">Transparent (renders as black)</option>
              <option value="color">Solid color</option>
            </select>
            {cutoutBackground === "color" && (
              <input type="color" value={cutoutColor} onChange={(e) => setCutoutColor(e.target.value)} className="h-6 w-8" />
            )}
            <button className={buttonClass()} disabled={busy || cutout?.status === "pending"} onClick={handleRequestCutout}>
              Remove background
            </button>
            {cutout && (
              <span className="text-gray-500">
                status: <span className="font-mono">{cutout.status}</span>
                {cutout.status === "pending" && " (matting…)"}
                {cutout.error_msg && ` — ${cutout.error_msg}`}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
