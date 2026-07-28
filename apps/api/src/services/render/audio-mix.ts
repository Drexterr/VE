import type { VolumeEnvelopePoint } from "@reels/edl-schema";

/**
 * SRD §7's add_audio_track(audio_id, start_time, volume_envelope): a music/audio clip mixed in
 * alongside the main video track's audio, with volume varying over time for ducking under
 * dialogue. Builds an ffmpeg `volume=eval=frame` expression from the envelope points — same
 * piecewise-linear contract as Keyframe (packages/edl-schema's VolumeEnvelopePointSchema comment),
 * just without easing (a volume duck is a simple ramp, not an eased animation).
 */
export function buildVolumeEnvelopeExpr(points: VolumeEnvelopePoint[]): string {
  if (points.length === 0) return "1";
  const sorted = [...points].sort((a, b) => a.time_sec - b.time_sec);
  if (sorted.length === 1) return String(sorted[0].volume);

  let expr = String(sorted[sorted.length - 1].volume);
  for (let i = sorted.length - 2; i >= 0; i--) {
    const p1 = sorted[i];
    const p2 = sorted[i + 1];
    const span = p2.time_sec - p1.time_sec;
    const segment =
      span === 0 ? String(p2.volume) : `(${p1.volume}+(${p2.volume - p1.volume})*((t-${p1.time_sec})/${span}))`;
    expr = `if(lt(t,${p2.time_sec}),${segment},${expr})`;
  }
  expr = `if(lt(t,${sorted[0].time_sec}),${sorted[0].volume},${expr})`;
  return expr;
}
