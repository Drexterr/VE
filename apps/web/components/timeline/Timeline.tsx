"use client";

import type { Clip, EDL, Operation, Track } from "@reels/edl-schema";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/primitives";
import { LoaderIcon, ScissorsIcon, TrashIcon } from "@/components/ui/icons";
import type { Media } from "@/lib/api-client";
import { mediaDisplayName } from "@/lib/format";
import { ClipInspector } from "./ClipInspector";
import { clipDurationSec, computeMove, computeTrimLeft, computeTrimRight, secondsToPixels } from "./geometry";

const PX_PER_SEC = 60;
const TRIM_HANDLE_PX = 8;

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
  const dragRef = useRef<DragState | null>(null);

  const mediaNameById = new Map(media.map((m) => [m.id, mediaDisplayName(m.storage_key)]));
  function clipLabel(clip: Clip): string {
    return clip.text?.text ?? (clip.media_id && mediaNameById.get(clip.media_id)) ?? clip.media_id ?? clip.id;
  }

  const allClips = edl.tracks.flatMap((t) => t.clips);
  const totalDurationSec = Math.max(15, ...allClips.map((c) => c.start_time_sec + clipDurationSec(c)), 0);
  const selectedClip = allClips.find((c) => c.id === selectedClipId) ?? null;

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

      setBusy(true);
      try {
        if (current.mode === "move") {
          const { new_start_time_sec } = computeMove(clip.start_time_sec, current.deltaX, PX_PER_SEC);
          await onOperation({ tool: "move_clip", clip_id: clip.id, new_start_time_sec });
        } else if (current.mode === "trim-left") {
          const { new_in, new_out } = computeTrimLeft(clip.in_point_sec, clip.out_point_sec, current.deltaX, PX_PER_SEC);
          await onOperation({ tool: "trim_clip", clip_id: clip.id, new_in, new_out });
        } else {
          const { new_in, new_out } = computeTrimRight(clip.in_point_sec, clip.out_point_sec, current.deltaX, PX_PER_SEC);
          await onOperation({ tool: "trim_clip", clip_id: clip.id, new_in, new_out });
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
  }, [edl]);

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
          style={{ width: secondsToPixels(totalDurationSec, PX_PER_SEC), height: 22 }}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setPlayheadSec(Math.max(0, (e.clientX - rect.left) / PX_PER_SEC));
          }}
        >
          {Array.from({ length: Math.ceil(totalDurationSec) + 1 }).map((_, s) => (
            <span key={s} className="absolute top-1" style={{ left: secondsToPixels(s, PX_PER_SEC) }}>
              {s % 5 === 0 ? <span className="font-medium text-gray-500">{s}s</span> : "·"}
            </span>
          ))}
        </div>

        <div className="relative" style={{ width: secondsToPixels(totalDurationSec, PX_PER_SEC) }}>
          <div
            className="pointer-events-none absolute top-0 z-10 h-full w-px bg-red-500"
            style={{ left: secondsToPixels(playheadSec, PX_PER_SEC) }}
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
                let left = secondsToPixels(clip.start_time_sec, PX_PER_SEC);
                let width = secondsToPixels(duration, PX_PER_SEC);

                if (isDraggingThis && drag.mode === "move") left += previewDeltaPx;
                if (isDraggingThis && drag.mode === "trim-left") {
                  left += previewDeltaPx;
                  width -= previewDeltaPx;
                }
                if (isDraggingThis && drag.mode === "trim-right") {
                  width += previewDeltaPx;
                }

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
        Drag a clip to move it, drag its edges to trim, click to select. Click the ruler to set the playhead, then
        Split. Waveform display and ripple/roll trim modes aren&apos;t implemented yet (see ROADMAP.md).
      </p>

      {selectedClip && (
        <ClipInspector
          projectId={projectId}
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
