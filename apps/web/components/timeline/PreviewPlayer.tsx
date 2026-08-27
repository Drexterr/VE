"use client";

import type { Clip } from "@reels/edl-schema";
import { useEffect, useRef } from "react";
import type { Media } from "@/lib/api-client";
import { FilmIcon } from "@/components/ui/icons";

// P0 preview/proxy pipeline (ROADMAP.md): "editing currently requires a rendered preview/final"
// was the gap — this plays the selected clip's low-res proxy (never the 9:16 render output; a
// proxy previews the *source footage*, apps/api's compile.ts docs the same distinction) synced
// to the timeline's playhead, so scrubbing/inspecting a clip doesn't need a render at all.
//
// Deliberately one-directional (timeline playhead -> player position), not a full virtual
// multi-clip timeline transport: dragging the ruler or clicking a clip seeks this player, but
// playing the video back doesn't drive the outer playhead. A real seamless-across-clips preview
// transport (matching how a full NLE plays through cuts/transitions) is a materially bigger
// client-side compositing problem — out of scope here, and flagged as such rather than half-built.
export function PreviewPlayer({ clip, media, playheadSec }: { clip: Clip | null; media: Media[]; playheadSec: number }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaItem = clip?.media_id ? media.find((m) => m.id === clip.media_id) : undefined;

  // Keep the player positioned at the clip's own footage matching the current timeline playhead
  // — e.g. clicking the ruler at 6.5s on a clip that starts at 5s with in_point_sec=1 seeks the
  // proxy to 2.5s. A small epsilon avoids fighting the video element's own natural playback
  // (this effect re-fires on every playheadSec tick if something else were driving it; nothing
  // does today, but the guard keeps this robust if a caller later ticks playheadSec while
  // playing).
  useEffect(() => {
    if (!clip || !videoRef.current) return;
    const localSec = clip.in_point_sec + (playheadSec - clip.start_time_sec);
    const clamped = Math.max(clip.in_point_sec, Math.min(clip.out_point_sec, localSec));
    if (Math.abs(videoRef.current.currentTime - clamped) > 0.15) {
      videoRef.current.currentTime = clamped;
    }
  }, [clip, playheadSec]);

  function handleTimeUpdate() {
    // Defensive clamp only — playback within the clip's own trim range. A user can still drag
    // the native seek bar past out_point_sec momentarily; this pulls it back on the next tick
    // rather than fighting the drag itself.
    if (!clip || !videoRef.current) return;
    if (videoRef.current.currentTime >= clip.out_point_sec) {
      videoRef.current.pause();
      videoRef.current.currentTime = clip.out_point_sec;
    }
  }

  if (!clip || !clip.media_id) {
    return (
      <div className="flex h-40 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-gray-200 bg-gray-50/60 text-xs text-gray-400">
        <FilmIcon className="h-5 w-5" />
        Select a clip to preview it.
      </div>
    );
  }

  if (!mediaItem?.proxy_url) {
    return (
      <div className="flex h-40 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-gray-200 bg-gray-50/60 text-xs text-gray-400">
        <FilmIcon className="h-5 w-5" />
        {mediaItem?.status === "ready" ? "No preview available for this clip." : "Preview isn't ready yet — still ingesting."}
      </div>
    );
  }

  return (
    <video
      key={mediaItem.id}
      ref={videoRef}
      src={mediaItem.proxy_url}
      controls
      onTimeUpdate={handleTimeUpdate}
      className="max-h-64 w-full rounded-lg border border-gray-200 bg-black object-contain"
    />
  );
}
