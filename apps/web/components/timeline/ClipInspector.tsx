"use client";

import type { Clip, EDL, Easing, Keyframe, Operation } from "@reels/edl-schema";
import { useEffect, useState } from "react";
import { api, type AiCutout, type Media } from "@/lib/api-client";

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
  edl,
  media,
  clip,
  label,
  playheadSec,
  onOperation,
  onCutoutRequested,
}: {
  projectId: string;
  edl: EDL;
  media: Media[];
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

  // Manual-editing essentials: editable captions (update_clip_text) — a caption/text clip could
  // be added but never edited afterward, meaning a typo meant delete-and-recreate.
  const [captionText, setCaptionText] = useState(clip.text?.text ?? "");
  useEffect(() => {
    queueMicrotask(() => setCaptionText(clip.text?.text ?? ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);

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

  // ADR-018: a clip on a "video" track can be sent to a different video track (an overlay layer
  // added via Timeline's "+ Video layer" button) to become a picture-in-picture / cutaway
  // composited over the base track, instead of part of the main sequence. Only offered between
  // video tracks — moving a caption/audio clip onto a video track isn't a validation error at
  // the schema level, but it's not a meaningful editing action either.
  const currentTrack = edl.tracks.find((t) => t.clips.some((c) => c.id === clip.id));
  const otherVideoTracks = currentTrack?.kind === "video" ? edl.tracks.filter((t) => t.kind === "video" && t.id !== currentTrack.id) : [];
  const [moveTargetTrackId, setMoveTargetTrackId] = useState(otherVideoTracks[0]?.id ?? "");
  // This component isn't remounted when the selected clip changes (Timeline.tsx renders it
  // without a `key`, matching every other piece of local state here) — reset the target-track
  // selection whenever the clip changes so a stale track id from a previously selected clip
  // can't be submitted for a clip it no longer applies to.
  useEffect(() => {
    // Deferred a tick (react-hooks/set-state-in-effect: no synchronous setState in an effect
    // body).
    queueMicrotask(() => setMoveTargetTrackId(otherVideoTracks[0]?.id ?? ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);

  // ADR-021: track_subject now actually renders (compile.ts converts the referenced face
  // track's per-frame bbox into pan/zoom keyframes) — offers the clip's media's detected face
  // tracks as real choices rather than a bare track id the user would have no way to identify.
  const clipMedia = clip.media_id ? media.find((m) => m.id === clip.media_id) : undefined;
  const faceTracks = clipMedia?.faces ?? [];
  const [subjectTrackId, setSubjectTrackId] = useState(clip.subject_track?.track_id ?? faceTracks[0]?.track_id ?? "");
  useEffect(() => {
    queueMicrotask(() => setSubjectTrackId(clip.subject_track?.track_id ?? faceTracks[0]?.track_id ?? ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-gray-200 bg-gray-50/60 p-4 text-xs">
      <p className="font-semibold text-gray-800">Clip: {label}</p>

      {isTextLikeClip && (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Caption text</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className={`${fieldClass()} min-w-[12rem] flex-1`}
              value={captionText}
              onChange={(e) => setCaptionText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && captionText.trim() && run({ tool: "update_clip_text", clip_id: clip.id, text: captionText })}
              placeholder="Caption text"
            />
            <button
              className={buttonClass()}
              disabled={busy || !captionText.trim() || captionText === clip.text?.text}
              onClick={() => run({ tool: "update_clip_text", clip_id: clip.id, text: captionText })}
            >
              Save text
            </button>
          </div>
        </div>
      )}

      {otherVideoTracks.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
            Layer — currently on {currentTrack?.id}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select className={fieldClass()} value={moveTargetTrackId} onChange={(e) => setMoveTargetTrackId(e.target.value)}>
              {otherVideoTracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id}
                </option>
              ))}
            </select>
            <button
              className={buttonClass()}
              disabled={busy || !moveTargetTrackId}
              onClick={() => run({ tool: "move_clip_to_track", clip_id: clip.id, track_id: moveTargetTrackId })}
            >
              Move to layer
            </button>
          </div>
          <p className="text-gray-500">
            A clip on a second video track composites on top of the base track at its own timing — use position/scale
            keyframes above to make it picture-in-picture.
          </p>
        </div>
      )}

      {!isTextLikeClip && faceTracks.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
            Track subject
            {clip.subject_track && <span className="ml-1 normal-case text-gray-400">— currently: {clip.subject_track.track_id}</span>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select className={fieldClass()} value={subjectTrackId} onChange={(e) => setSubjectTrackId(e.target.value)}>
              {faceTracks.map((t) => (
                <option key={t.track_id} value={t.track_id}>
                  {t.track_id} ({t.frames.length} detections)
                </option>
              ))}
            </select>
            <button
              className={buttonClass()}
              disabled={busy || !subjectTrackId}
              onClick={() => run({ tool: "track_subject", clip_id: clip.id, ref: { track_id: subjectTrackId, target_type: "face" } })}
            >
              Lock zoom to this subject
            </button>
          </div>
          <p className="text-gray-500">Pans/zooms the clip to keep this detected face centered — a real render-time crop, not just metadata.</p>
        </div>
      )}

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
