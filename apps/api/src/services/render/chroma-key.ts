import type { ChromaKeySettings } from "@reels/edl-schema";

/** "#00FF00" -> ffmpeg's "0x00FF00" color literal; passes through anything already ffmpeg-shaped. */
function toFfmpegColor(color: string): string {
  return color.startsWith("#") ? `0x${color.slice(1)}` : color;
}

/**
 * FR-14 / ADR-009: standard CPU chroma key, deliberately cheap (no ML inference) — the opposite
 * cost profile from apply_ai_background_removal. `colorkey` keys the given color out to alpha;
 * `despill` (skipped when spill_suppression is 0, since it's not a free filter to run) removes
 * the color-cast halo keying alone leaves on hair/edges. The keyed clip still has a green-screen
 * -shaped hole full of transparency after this — the caller composites it onto a background
 * (compile.ts flattens onto black, since ChromaKeySettings doesn't carry a background choice the
 * way AICutoutSettings does).
 */
export function buildChromaKeyFilters(settings: ChromaKeySettings, inputLabel: string, outputLabel: string): string[] {
  const color = toFfmpegColor(settings.key_color);
  const keyedLabel = settings.spill_suppression > 0 ? `${outputLabel}_prekey` : outputLabel;

  const filters = [`[${inputLabel}]colorkey=${color}:${settings.tolerance}:${settings.edge_feather},format=yuva420p[${keyedLabel}]`];
  if (settings.spill_suppression > 0) {
    filters.push(`[${keyedLabel}]despill=type=green:mix=${settings.spill_suppression}[${outputLabel}]`);
  }
  return filters;
}
