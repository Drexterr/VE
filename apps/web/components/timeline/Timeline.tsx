"use client";

import type { Clip, EDL, Operation, Track } from "@reels/edl-schema";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/primitives";
import { LayersIcon, LoaderIcon, ScissorsIcon, TrashIcon } from "@/components/ui/icons";
import type { Media } from "@/lib/api-client";
import { mediaDisplayName } from "@/lib/format";
import { ClipInspector } from "./ClipInspector";
import { PreviewPlayer } from "./PreviewPlayer";
import {
  clipDurationSec,
  computeMove,
  computeRippleShifts,
  computeTrimLeft,
  computeTrimRight,
  findSnapTarget,
  secondsToPixels,
  sliceWaveformPeaks,
} from "./geometry";

const WAVEFORM_BAR_COUNT = 40;

const MIN_PX_PER_SEC = 15;
const MAX_PX_PER_SEC = 240;
const DEFAULT_PX_PER_SEC = 60;
const ZOOM_STEP_PX_PER_SEC = 20;
const TRIM_HANDLE_PX = 8;
// A fixed on-screen snap catch radius, translated to seconds via the current zoom — snapping
// should feel the same at any zoom level, not get harder to trigger when zoomed out.
const SNAP_THRESHOLD_PX = 8;
// Arrow-key nudge: coarser than a single frame (no frame rate is known client-side without
// probing the source) but fine enough for small manual adjustments.
const NUDGE_SEC = 0.1;

const TRACK_COLORS: Record<Track["kind"], string> = {
  video: "bg-blue-500",
  audio: "bg-emerald-500",
  caption: "bg-amber-500",
  text: "bg-purple-500",
};

type DragMode = "move" | "trim-left" | "trim-right";
type DragState = { clipId: string; mode: DragMode; startX: number; deltaX: number };

export function Timeline({
  projectId,
  edl,
  media,
  onOperation,
  onEdlReplaced,
}: {
  projectId: string;
  edl: EDL;
  media: Media[];
  onOperation: (op: Operation) => Promise<void>;
  onEdlReplaced: () => void;
}) {
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [busy, setBusy] = useState(false);
  const [pxPerSec, setPxPerSec] = useState(DEFAULT_PX_PER_SEC);
  // Ripple trim: OFF by default (matches most NLEs — an explicit opt-in, not the default
  // surprise of every trim silently reshuffling everything after it). See handleMouseUpTrim's
  // own comment for the exact semantics this toggle switches between.
  const [rippleMode, setRippleMode] = useState(false);
  const dragRef = useRef<DragState | null>(null);

  const mediaById = new Map(media.map((m) => [m.id, m]));
  const mediaNameById = new Map(media.map((m) => [m.id, mediaDisplayName(m.storage_key)]));
  function clipLabel(clip: Clip): string {
    return clip.text?.text ?? (clip.media_id && mediaNameById.get(clip.media_id)) ?? clip.media_id ?? clip.id;
  }

  // P0 preview/proxy pipeline: the trimmed slice of this clip's source media's waveform,
  // resampled to a fixed bar count (see geometry.ts's sliceWaveformPeaks doc comment).
  function clipWaveformBars(clip: Clip): number[] {
    const item = clip.media_id ? mediaById.get(clip.media_id) : undefined;
    if (!item?.waveform_peaks || !item.duration_sec) return [];
    return sliceWaveformPeaks(item.waveform_peaks, item.duration_sec, clip.in_point_sec, clip.out_point_sec, WAVEFORM_BAR_COUNT);
  }

  const allClips = edl.tracks.flatMap((t) => t.clips);
  const totalDurationSec = Math.max(15, ...allClips.map((c) => c.start_time_sec + clipDurationSec(c)), 0);
  const selectedClip = allClips.find((c) => c.id === selectedClipId) ?? null;
  const snapThresholdSec = SNAP_THRESHOLD_PX / pxPerSec;

  // Manual-editing essentials: snapping. Candidates are every OTHER clip's start/end (any
  // track — snapping a video clip to a caption's edge is just as useful as to another video
  // clip's) plus the playhead, so a drag can align to whatever's already on the timeline.
  function snapCandidatesExcluding(clipId: string): number[] {
    const candidates = [playheadSec];
    for (const c of allClips) {
      if (c.id === clipId) continue;
      candidates.push(c.start_time_sec, c.start_time_sec + clipDurationSec(c));
    }
    return candidates;
  }

  /** For a move: snaps whichever of the clip's start/end edges is closer to a candidate. */
  function snappedMoveStart(rawStart: number, durationSec: number, candidates: number[]): number {
    const startSnap = findSnapTarget(rawStart, candidates, snapThresholdSec);
    const endSnap = findSnapTarget(rawStart + durationSec, candidates, snapThresholdSec);
    if (startSnap === null && endSnap === null) return rawStart;
    if (startSnap === null) return endSnap! - durationSec;
    if (endSnap === null) return startSnap;
    const startDelta = Math.abs(startSnap - rawStart);
    const endDelta = Math.abs(endSnap - durationSec - rawStart);
    return startDelta <= endDelta ? startSnap : endSnap - durationSec;
  }

  useEffect(() => {
    dragRef.current = drag;
  }, [drag]);

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      if (!dragRef.current) return;
      setDrag((d) => (d ? { ...d, deltaX: e.clientX - d.startX } : d));
    }

    async function onMouseUp() {
      const current = dragRef.current;
      if (!current) return;
      setDrag(null);

      // A near-zero-distance mouseup is a click, not a drag — don't fire an operation for it.
      if (Math.abs(current.deltaX) < 3) return;

      const track = edl.tracks.find((t) => t.clips.some((c) => c.id === current.clipId));
      const clip = track?.clips.find((c) => c.id === current.clipId);
      if (!track || !clip) return;

      const candidates = snapCandidatesExcluding(clip.id);

      setBusy(true);
      try {
        if (current.mode === "move") {
          const raw = computeMove(clip.start_time_sec, current.deltaX, pxPerSec);
          const new_start_time_sec = snappedMoveStart(raw.new_start_time_sec, clipDurationSec(clip), candidates);
          await onOperation({ tool: "move_clip", clip_id: clip.id, new_start_time_sec });
        } else if (current.mode === "trim-left") {
          const raw = computeTrimLeft(clip.in_point_sec, clip.out_point_sec, clip.start_time_sec, current.deltaX, pxPerSec);
          const snappedStart = findSnapTarget(raw.new_start_time_sec, candidates, snapThresholdSec);
          const new_in = snappedStart !== null ? raw.new_in + (snappedStart - raw.new_start_time_sec) : raw.new_in;
          const anchoredStart = snappedStart ?? raw.new_start_time_sec;

          if (rippleMode) {
            // Ripple: the point of trimming an edge in ripple mode is to insert/delete time at
            // that point in the track, not to keep the clip's own footprint fixed — so this
            // deliberately does NOT use the end-anchored start_time_sec above. start_time_sec
            // stays at its ORIGINAL value (only in_point_sec changes), which means the clip's
            // OWN end moves — then every later clip on the track shifts by that same delta to
            // stay contiguous, closing the gap (or absorbing the overlap) the trim just made.
            const oldEndSec = clip.start_time_sec + clipDurationSec(clip);
            const newEndSec = clip.start_time_sec + (raw.new_out - new_in);
            await onOperation({ tool: "trim_clip", clip_id: clip.id, new_in, new_out: raw.new_out });
            for (const shift of computeRippleShifts(track.clips, clip.id, oldEndSec, newEndSec - oldEndSec)) {
              await onOperation({ tool: "move_clip", clip_id: shift.id, new_start_time_sec: shift.new_start_time_sec });
            }
          } else {
            // Plain trim: the edge you didn't drag (the clip's END) stays anchored on the
            // timeline — geometry.ts's computeTrimLeft doc comment has the full "why" (this was
            // a real, confirmed mismatch between the drag preview and the committed result
            // before start_time_sec was shifted to match).
            await onOperation({ tool: "trim_clip", clip_id: clip.id, new_in, new_out: raw.new_out });
            await onOperation({ tool: "move_clip", clip_id: clip.id, new_start_time_sec: anchoredStart });
          }
        } else {
          const raw = computeTrimRight(clip.in_point_sec, clip.out_point_sec, current.deltaX, pxPerSec);
          const rawEdgeAbs = clip.start_time_sec + raw.new_out - clip.in_point_sec;
          const snappedEdge = findSnapTarget(rawEdgeAbs, candidates, snapThresholdSec);
          const new_out = snappedEdge !== null ? raw.new_out + (snappedEdge - rawEdgeAbs) : raw.new_out;

          await onOperation({ tool: "trim_clip", clip_id: clip.id, new_in: raw.new_in, new_out });

          if (rippleMode) {
            const oldEndSec = clip.start_time_sec + clipDurationSec(clip);
            const newEndSec = clip.start_time_sec + (new_out - raw.new_in);
            for (const shift of computeRippleShifts(track.clips, clip.id, oldEndSec, newEndSec - oldEndSec)) {
              await onOperation({ tool: "move_clip", clip_id: shift.id, new_start_time_sec: shift.new_start_time_sec });
            }
          }
        }
      } finally {
        setBusy(false);
      }
    }

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edl, pxPerSec, rippleMode, playheadSec]);

  function startDrag(e: React.MouseEvent, clipId: string, mode: DragMode) {
    e.preventDefault();
    e.stopPropagation();
    setSelectedClipId(clipId);
    setDrag({ clipId, mode, startX: e.clientX, deltaX: 0 });
  }

  async function handleDelete() {
    if (!selectedClipId) return;
    setBusy(true);
    try {
      await onOperation({ tool: "remove_clip", clip_id: selectedClipId });
      setSelectedClipId(null);
    } finally {
      setBusy(false);
    }
  }

  // ADR-018: a second (or third, ...) "video" track composites as a time-positioned overlay
  // layer on top of the base track — needed to place picture-in-picture / layered clips at all,
  // since add_clip_to_timeline requires an already-existing track_id.
  async function handleAddVideoLayer() {
    setBusy(true);
    try {
      await onOperation({ tool: "add_track", track_id: `video-${Date.now()}`, kind: "video" });
    } finally {
      setBusy(false);
    }
  }

  async function handleSplit() {
    if (!selectedClipId) return;
    const track = edl.tracks.find((t) => t.clips.some((c) => c.id === selectedClipId));
    const clip = track?.clips.find((c) => c.id === selectedClipId);
    if (!track || !clip) return;

    const duration = clipDurationSec(clip);
    const offsetIntoClip = playheadSec - clip.start_time_sec;
    if (offsetIntoClip <= 0 || offsetIntoClip >= duration) return; // playhead not inside this clip

    const splitPointIn = clip.in_point_sec + offsetIntoClip;

    setBusy(true);
    try {
      await onOperation({ tool: "trim_clip", clip_id: clip.id, new_in: clip.in_point_sec, new_out: splitPointIn });
      const secondHalf: Clip = {
        ...clip,
        id: `${clip.id}-split-${Date.now()}`,
        in_point_sec: splitPointIn,
        out_point_sec: clip.out_point_sec,
        start_time_sec: playheadSec,
      };
      await onOperation({ tool: "add_clip_to_timeline", track_id: track.id, clip: secondHalf });
    } finally {
      setBusy(false);
    }
  }

  async function handleNudgeClip(clipId: string, deltaSec: number) {
    const clip = allClips.find((c) => c.id === clipId);
    if (!clip) return;
    setBusy(true);
    try {
      await onOperation({ tool: "move_clip", clip_id: clipId, new_start_time_sec: Math.max(0, clip.start_time_sec + deltaSec) });
    } finally {
      setBusy(false);
    }
  }

  // Manual-editing essentials: keyboard shortcuts. Ignored while focus is inside a text input
  // (or with a modifier held) so this doesn't hijack typing elsewhere on the page (the prompt
  // bar, auth form, caption text box) or browser/OS shortcuts (Cmd/Ctrl+anything).
  useEffect(() => {
    function isTypingTarget(el: EventTarget | null): boolean {
      if (!(el instanceof HTMLElement)) return false;
      return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
    }

    function onKeyDown(e: KeyboardEvent) {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;

      if ((e.key === "Delete" || e.key === "Backspace") && selectedClipId) {
        e.preventDefault();
        handleDelete();
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        handleSplit();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const deltaSec = e.key === "ArrowLeft" ? -NUDGE_SEC : NUDGE_SEC;
        if (e.shiftKey && selectedClipId) {
          handleNudgeClip(selectedClipId, deltaSec);
        } else {
          setPlayheadSec((p) => Math.max(0, p + deltaSec));
        }
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setPxPerSec((z) => Math.min(MAX_PX_PER_SEC, z + ZOOM_STEP_PX_PER_SEC));
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        setPxPerSec((z) => Math.max(MIN_PX_PER_SEC, z - ZOOM_STEP_PX_PER_SEC));
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClipId, edl, playheadSec]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="danger" disabled={!selectedClipId || busy} onClick={handleDelete}>
          <TrashIcon className="h-3.5 w-3.5" />
          Delete clip
        </Button>
        <Button size="sm" disabled={!selectedClipId || busy} onClick={handleSplit}>
          <ScissorsIcon className="h-3.5 w-3.5" />
          Split at playhead ({playheadSec.toFixed(1)}s)
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={handleAddVideoLayer}>
          <LayersIcon className="h-3.5 w-3.5" />
          Add video layer
        </Button>
        <Button
          size="sm"
          variant={rippleMode ? "primary" : "ghost"}
          onClick={() => setRippleMode((r) => !r)}
          title="When on, trimming a clip's edge shifts every later clip on the track to stay contiguous instead of leaving a gap or overlap."
        >
          Ripple: {rippleMode ? "On" : "Off"}
        </Button>
        <div className="ml-1 flex items-center gap-1 rounded-md border border-gray-200 bg-white px-1 py-0.5">
          <button
            className="rounded px-1.5 py-0.5 text-xs font-medium text-gray-600 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
            disabled={pxPerSec <= MIN_PX_PER_SEC}
            onClick={() => setPxPerSec((z) => Math.max(MIN_PX_PER_SEC, z - ZOOM_STEP_PX_PER_SEC))}
            title="Zoom out (-)"
          >
            −
          </button>
          <span className="w-10 text-center text-[10px] text-gray-400">{Math.round((pxPerSec / DEFAULT_PX_PER_SEC) * 100)}%</span>
          <button
            className="rounded px-1.5 py-0.5 text-xs font-medium text-gray-600 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40"
            disabled={pxPerSec >= MAX_PX_PER_SEC}
            onClick={() => setPxPerSec((z) => Math.min(MAX_PX_PER_SEC, z + ZOOM_STEP_PX_PER_SEC))}
            title="Zoom in (+)"
          >
            +
          </button>
        </div>
        {busy && (
          <span className="flex items-center gap-1 text-xs text-gray-400">
            <LoaderIcon className="h-3 w-3" />
            saving…
          </span>
        )}
      </div>

      <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-gray-50/60" style={{ width: "100%" }}>
        <div
          className="relative cursor-crosshair select-none border-b border-gray-200 bg-white text-[10px] text-gray-400"
          style={{ width: secondsToPixels(totalDurationSec, pxPerSec), height: 22 }}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setPlayheadSec(Math.max(0, (e.clientX - rect.left) / pxPerSec));
          }}
        >
          {Array.from({ length: Math.ceil(totalDurationSec) + 1 }).map((_, s) => (
            <span key={s} className="absolute top-1" style={{ left: secondsToPixels(s, pxPerSec) }}>
              {s % 5 === 0 ? <span className="font-medium text-gray-500">{s}s</span> : "·"}
            </span>
          ))}
        </div>

        <div className="relative" style={{ width: secondsToPixels(totalDurationSec, pxPerSec) }}>
          <div
            className="pointer-events-none absolute top-0 z-10 h-full w-px bg-red-500"
            style={{ left: secondsToPixels(playheadSec, pxPerSec) }}
          >
            <div className="absolute -left-1 -top-0.5 h-2 w-2 rounded-full bg-red-500" />
          </div>
          {edl.tracks.map((track) => (
            <div key={track.id} className="relative flex h-14 items-center border-b border-gray-200 last:border-b-0">
              <span className="pointer-events-none absolute left-1.5 top-1.5 z-20 rounded bg-white/90 px-1 text-[9px] font-semibold uppercase tracking-wide text-gray-400 ring-1 ring-gray-100">
                {track.kind}
              </span>
              {track.clips.map((clip) => {
                const isDraggingThis = drag?.clipId === clip.id;
                const previewDeltaPx = isDraggingThis ? drag.deltaX : 0;
                const duration = clipDurationSec(clip);
                let left = secondsToPixels(clip.start_time_sec, pxPerSec);
                let width = secondsToPixels(duration, pxPerSec);

                if (isDraggingThis && drag.mode === "move") left += previewDeltaPx;
                if (isDraggingThis && drag.mode === "trim-left") {
                  left += previewDeltaPx;
                  width -= previewDeltaPx;
                }
                if (isDraggingThis && drag.mode === "trim-right") {
                  width += previewDeltaPx;
                }

                const waveformBars = clipWaveformBars(clip);

                return (
                  <div
                    key={clip.id}
                    className={`absolute top-1.5 h-11 rounded-md shadow-sm ${TRACK_COLORS[track.kind]} ${
                      selectedClipId === clip.id ? "ring-2 ring-offset-1 ring-indigo-500" : ""
                    } flex cursor-grab items-center overflow-hidden px-2 text-[11px] font-medium text-white active:cursor-grabbing`}
                    style={{ left: Math.max(0, left), width: Math.max(4, width) }}
                    onMouseDown={(e) => startDrag(e, clip.id, "move")}
                    title={clipLabel(clip)}
                  >
                    {waveformBars.length > 0 && (
                      <div className="pointer-events-none absolute inset-x-1 bottom-1 flex h-5 items-end gap-px opacity-40">
                        {waveformBars.map((peak, i) => (
                          <div key={i} className="min-h-px flex-1 rounded-sm bg-white" style={{ height: `${Math.max(8, peak * 100)}%` }} />
                        ))}
                      </div>
                    )}
                    <div
                      className="absolute left-0 top-0 h-full cursor-ew-resize"
                      style={{ width: TRIM_HANDLE_PX }}
                      onMouseDown={(e) => startDrag(e, clip.id, "trim-left")}
                    />
                    <span className="truncate">{clipLabel(clip)}</span>
                    <div
                      className="absolute right-0 top-0 h-full cursor-ew-resize"
                      style={{ width: TRIM_HANDLE_PX }}
                      onMouseDown={(e) => startDrag(e, clip.id, "trim-right")}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <p className="text-xs text-gray-400">
        Drag a clip to move it, drag its edges to trim (snaps to other clips&apos; edges and the playhead), click to
        select. Click the ruler to set the playhead, then Split (S). Delete/Backspace removes the selected clip,
        ←/→ nudges the playhead (Shift+←/→ nudges the selected clip), +/− zooms. Ripple trim shifts every later clip
        on the track to stay contiguous; roll trim (moving two adjacent clips&apos; shared edge together) isn&apos;t
        implemented yet.
      </p>

      <PreviewPlayer clip={selectedClip} media={media} playheadSec={playheadSec} />

      {selectedClip && (
        <ClipInspector
          projectId={projectId}
          edl={edl}
          media={media}
          clip={selectedClip}
          label={clipLabel(selectedClip)}
          playheadSec={playheadSec}
          onOperation={onOperation}
          onCutoutRequested={onEdlReplaced}
        />
      )}
    </div>
  );
}
