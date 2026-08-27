import { emptyEDL, type Clip } from "@reels/edl-schema";
import { describe, expect, it } from "vitest";
import { compileEDL } from "./compile.js";

const clip: Clip = {
  id: "c1",
  media_id: "media-1",
  in_point_sec: 0,
  out_point_sec: 2,
  start_time_sec: 0,
  effects: [],
  keyframes: [],
};

function edlWithOneClip() {
  const edl = emptyEDL();
  edl.tracks.push({ id: "video-1", kind: "video", clips: [clip] });
  return edl;
}

describe("compileEDL: render_preview vs render_final", () => {
  const mediaPaths = new Map([["media-1", "/tmp/fixture.mp4"]]);

  it("defaults to final quality (1080x1920, medium preset) when no quality arg is given", () => {
    const compiled = compileEDL(edlWithOneClip(), mediaPaths, "/tmp/out.mp4", "/tmp");
    const filterComplex = compiled.args[compiled.args.indexOf("-filter_complex") + 1];
    expect(filterComplex).toContain("scale=1080:1920");
    expect(compiled.args).toContain("medium");
    expect(compiled.args).toContain("23");
  });

  it("enables +faststart so exports are progressively playable, not just fast to encode (NFR-6)", () => {
    const compiled = compileEDL(edlWithOneClip(), mediaPaths, "/tmp/out.mp4", "/tmp");
    expect(compiled.args).toContain("-movflags");
    expect(compiled.args[compiled.args.indexOf("-movflags") + 1]).toBe("+faststart");
  });

  // ADR-025: an explicit output -r is the render-side half of media normalization — without it,
  // clips whose source media has different (individually-correct) frame rates left ffmpeg's
  // concat/xfade timebase reconciliation implicit rather than an intentional, tested choice.
  it("sets an explicit constant output frame rate (-r 30), for both quality tiers", () => {
    const final = compileEDL(edlWithOneClip(), mediaPaths, "/tmp/out.mp4", "/tmp", "final");
    expect(final.args[final.args.indexOf("-r") + 1]).toBe("30");

    const preview = compileEDL(edlWithOneClip(), mediaPaths, "/tmp/out.mp4", "/tmp", "preview");
    expect(preview.args[preview.args.indexOf("-r") + 1]).toBe("30");
  });

  it("produces a smaller, faster-preset render for 'preview' quality", () => {
    const compiled = compileEDL(edlWithOneClip(), mediaPaths, "/tmp/out.mp4", "/tmp", "preview");
    const filterComplex = compiled.args[compiled.args.indexOf("-filter_complex") + 1];
    expect(filterComplex).toContain("scale=540:960");
    expect(compiled.args).toContain("ultrafast");
    expect(compiled.args).toContain("30");
  });

  it("scales caption fontsize down proportionally for preview so text isn't relatively oversized", () => {
    const edl = edlWithOneClip();
    edl.tracks.push({
      id: "caption-1",
      kind: "caption",
      clips: [{ ...clip, id: "cap1", media_id: null, text: { text: "hi", style_preset: "bold_pop_on" } }],
    });

    const finalCompiled = compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp", "final");
    const previewCompiled = compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp", "preview");

    const finalFilter = finalCompiled.args[finalCompiled.args.indexOf("-filter_complex") + 1];
    const previewFilter = previewCompiled.args[previewCompiled.args.indexOf("-filter_complex") + 1];

    expect(finalFilter).toContain("fontsize=48");
    expect(previewFilter).toContain("fontsize=24"); // half resolution -> half fontsize
  });
});

describe("compileEDL: Phase 2 effect stack", () => {
  const mediaPaths = new Map([["media-1", "/tmp/fixture.mp4"]]);

  function filterOf(edl: ReturnType<typeof edlWithOneClip>) {
    const compiled = compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp");
    return compiled.args[compiled.args.indexOf("-filter_complex") + 1];
  }

  it("compiles chroma key settings into a colorkey + despill filter chain, flattened onto black", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = {
      ...clip,
      chroma_key: { key_color: "#00FF00", tolerance: 0.4, edge_feather: 0.1, spill_suppression: 0.3 },
    };
    const filter = filterOf(edl);
    expect(filter).toContain("colorkey=0x00FF00:0.4:0.1");
    expect(filter).toContain("despill=type=green:mix=0.3");
    expect(filter).toContain("color=c=black");
    expect(filter).toContain("overlay=shortest=1");
  });

  it("skips despill entirely when spill_suppression is 0 (not a free filter to run)", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = {
      ...clip,
      chroma_key: { key_color: "#00FF00", tolerance: 0.4, edge_feather: 0.1, spill_suppression: 0 },
    };
    expect(filterOf(edl)).not.toContain("despill");
  });

  it("compiles blur, vignette, and lut effects into their ffmpeg filters", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = {
      ...clip,
      effects: [{ type: "blur", amount: 0.5 }, { type: "vignette", amount: 0.5 }, { type: "lut", preset_id: "bw" }],
    };
    const filter = filterOf(edl);
    expect(filter).toContain("gblur=sigma=10");
    expect(filter).toContain("vignette=PI/");
    expect(filter).toContain("hue=s=0");
  });

  it("compiles freeze_frame into a 3-way concat that holds the frame for duration_sec", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = { ...clip, effects: [{ type: "freeze_frame", at_sec: 1, duration_sec: 0.5 }] };
    const filter = filterOf(edl);
    expect(filter).toContain("concat=n=3:v=1:a=0");
    expect(filter).toContain("trim=duration=0.5");
  });

  // ADR-022: real segment-level ramps, not a single flattened average-speed factor.
  it("a single-point curve still compiles to one constant-speed segment (backward compatible with the old average-speed behavior)", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = { ...clip, effects: [{ type: "speed_ramp", curve: [{ time_sec: 0, speed: 2 }] }] };
    const filter = filterOf(edl);
    expect(filter).toContain("setpts=(1/2)*(PTS-STARTPTS)");
    expect(filter).toContain("atempo=2.0000");
    expect(filter).toContain("concat=n=1:v=1:a=0");
  });

  it("a multi-point curve compiles to multiple segments with DIFFERENT speeds — a real ramp, not one flattened factor", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = {
      ...clip,
      out_point_sec: 4, // 4s clip, curve spans it exactly
      effects: [
        {
          type: "speed_ramp",
          curve: [
            { time_sec: 0, speed: 0.5 },
            { time_sec: 2, speed: 2 },
            { time_sec: 4, speed: 0.5 },
          ],
        },
      ],
    };
    const filter = filterOf(edl);
    // Two segments (0-2, 2-4), each the average of its own two boundary speeds — 1.25 both
    // times here, but critically compiled as two SEPARATE trim+setpts+atempo chains, not one.
    expect(filter).toContain("trim=start=0:end=2,setpts=(1/1.25)*(PTS-STARTPTS)");
    expect(filter).toContain("trim=start=2:end=4,setpts=(1/1.25)*(PTS-STARTPTS)");
    expect(filter).toContain("concat=n=2:v=1:a=0");
    expect(filter).toContain("concat=n=2:v=0:a=1");
  });

  it("a ramped clip's ACTUAL output duration (not its pre-ramp trim length) drives the next clip's crossfade offset", () => {
    // Real bug this fixes: renderClipCore used to return the clip's pre-ramp clipDurationSec
    // unchanged even after speed-ramping it, so buildTransitionChain's crossfade offset math
    // (offset = cumulativeDurationSec - transitionDuration) was computed against the WRONG
    // duration for any ramped clip, hard-cutting or overlapping at the wrong point in a way
    // that would look wrong or fail depending on how far off it was — a pre-existing bug,
    // separate from (but entangled with) "the ramp itself isn't real."
    const edl = emptyEDL();
    // Clip 0: 2s trimmed, constant 2x speed -> 1s actual output duration.
    const rampedClip: Clip = { ...clip, id: "c0", effects: [{ type: "speed_ramp", curve: [{ time_sec: 0, speed: 2 }] }] };
    // Clip 1: crossfades in with a 0.3s transition.
    const secondClip: Clip = { ...clip, id: "c1", transitions: { in: { type: "fade", duration_sec: 0.3 } } };
    edl.tracks.push({ id: "video-1", kind: "video", clips: [rampedClip, secondClip] });

    const compiled = compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp");
    const filter = compiled.args[compiled.args.indexOf("-filter_complex") + 1];
    // offset = cumulativeDurationSec (1, the RAMPED duration) - 0.3 = 0.7. The old bug would
    // have used the pre-ramp 2s trim length instead, producing offset=1.7.
    expect(filter).toContain("offset=0.7");
    expect(filter).not.toContain("offset=1.7");
  });

  it("compiles keyframes into an animated scale/rotate/opacity chain composited over a canvas", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = {
      ...clip,
      keyframes: [
        { property: "scale", time_sec: 0, value: 0.5, easing: "linear" },
        { property: "scale", time_sec: 1, value: 1, easing: "linear" },
      ],
    };
    const filter = filterOf(edl);
    expect(filter).toContain("eval=frame");
    expect(filter).toContain("rotate=a=");
    expect(filter).toContain("geq=r='r(X\\,Y)'"); // opacity applied via geq, not colorchannelmixer (see compile.ts's comment on why)
    expect(filter).toContain("overlay=x=");
    expect(filter).toContain("setsar=1"); // must normalize SAR so concat doesn't reject a mismatched link
  });

  it("mixes an additional audio track in under the main audio, applying its volume envelope", () => {
    const edl = edlWithOneClip();
    edl.tracks.push({
      id: "audio-1",
      kind: "audio",
      clips: [
        {
          id: "music-1",
          media_id: "music-1",
          in_point_sec: 0,
          out_point_sec: 2,
          start_time_sec: 1,
          effects: [],
          keyframes: [],
          volume_envelope: [{ time_sec: 0, volume: 1 }, { time_sec: 2, volume: 0.2 }],
        },
      ],
    });
    const compiled = compileEDL(
      edl,
      new Map([...mediaPaths, ["music-1", "/tmp/music.mp3"]]),
      "/tmp/out.mp4",
      "/tmp",
    );
    const filter = compiled.args[compiled.args.indexOf("-filter_complex") + 1];
    expect(filter).toContain("volume=eval=frame:volume=");
    expect(filter).toContain("adelay=1000:all=1"); // start_time_sec=1 -> 1000ms delay
    expect(filter).toContain("amix=inputs=2");
    expect(compiled.args).toContain("/tmp/music.mp3"); // audio track media resolved as its own ffmpeg input
  });

  it("applies drop_shadow to caption drawtext via shadowx/shadowy/shadowcolor", () => {
    const edl = edlWithOneClip();
    edl.tracks.push({
      id: "caption-1",
      kind: "caption",
      clips: [{ ...clip, id: "cap1", media_id: null, effects: [{ type: "drop_shadow" }], text: { text: "hi", style_preset: "bold_pop_on" } }],
    });
    const filter = filterOf(edl);
    expect(filter).toContain("shadowx=");
    expect(filter).toContain("shadowcolor=black@0.7");
  });

  it("composites a ready AI-cutout matte over the requested background color, decoding it as libvpx-vp9", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = {
      ...clip,
      ai_cutout: { background_source: "color", background_value: "#112233" },
    };
    const compiled = compileEDL(
      edl,
      mediaPaths,
      "/tmp/out.mp4",
      "/tmp",
      "final",
      new Map([["c1", "/tmp/matte.webm"]]),
    );
    expect(compiled.args).toContain("libvpx-vp9");
    expect(compiled.args).toContain("/tmp/matte.webm");
    const filter = compiled.args[compiled.args.indexOf("-filter_complex") + 1];
    expect(filter).toContain("color=c=0x112233");
    expect(filter).toContain("overlay=shortest=1");
  });

  it("throws a clear error when a clip has ai_cutout settings but no ready matte was resolved", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = { ...clip, ai_cutout: { background_source: "transparent" } };
    expect(() => compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp")).toThrow(/no completed matte/);
  });

  it("renders overlay clips from a 'text' kind track, not just 'caption'", () => {
    const edl = edlWithOneClip();
    edl.tracks.push({
      id: "text-1",
      kind: "text",
      clips: [{ ...clip, id: "title1", media_id: null, text: { text: "Title Card", style_preset: "bold_pop_on" } }],
    });
    const filter = filterOf(edl);
    expect(filter).toContain("drawtext");
  });
});

// ADR-018: a second "video" track composites as a time-positioned overlay layer on top of the
// base track, instead of being silently ignored (the P0 gap: "the renderer explicitly processes
// one sequential video track and ignores overlap timing").
describe("compileEDL: multi-track video compositing (ADR-018)", () => {
  const mediaPaths = new Map([
    ["media-1", "/tmp/base.mp4"],
    ["media-2", "/tmp/overlay.mp4"],
  ]);

  function edlWithBaseAndOverlay(overlayClip: Partial<Clip>) {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [clip] }); // base track, spans [0, 2)
    edl.tracks.push({
      id: "video-2",
      kind: "video",
      clips: [{ ...clip, id: "ovl1", media_id: "media-2", start_time_sec: 5, ...overlayClip }],
    });
    return edl;
  }

  function filterOf(overlayClip: Partial<Clip>) {
    const compiled = compileEDL(edlWithBaseAndOverlay(overlayClip), mediaPaths, "/tmp/out.mp4", "/tmp");
    return compiled.args[compiled.args.indexOf("-filter_complex") + 1];
  }

  it("only the first video track feeds the base concat/transition chain — additional video tracks are not concatenated", () => {
    const filter = filterOf({});
    // The overlay clip's own decoded label must never reach buildTransitionChain's concat input
    // list the way base-track clips do — it should only appear as an `overlay=` second input.
    expect(filter).not.toMatch(/concat=n=2/);
  });

  it("time-shifts the overlay clip's pts to its start_time_sec and gates visibility with enable=between(t,...)", () => {
    const filter = filterOf({ start_time_sec: 5 });
    expect(filter).toContain("setpts=PTS-STARTPTS+5/TB");
    expect(filter).toContain("enable='between(t\\,5\\,7)'"); // start 5, duration 2 (out 2 - in 0)
  });

  it("an overlay clip with no keyframes fill-crops and composites without shortest=1 (would truncate the whole base track)", () => {
    const filter = filterOf({});
    expect(filter).toContain("scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920");
    expect(filter).not.toContain("overlay=shortest=1");
    expect(filter).toMatch(/overlay=enable='between\(t\\,5\\,7\)'/);
  });

  it("an overlay clip with keyframes positions itself via overlay x/y (picture-in-picture), still gated by enable", () => {
    const filter = filterOf({
      keyframes: [
        { property: "scale", time_sec: 0, value: 0.3, easing: "linear" },
        { property: "position_x", time_sec: 0, value: 50, easing: "linear" },
        { property: "position_y", time_sec: 0, value: 50, easing: "linear" },
      ],
    });
    expect(filter).toContain("overlay=x=");
    expect(filter).toMatch(/overlay=x='\([\s\S]*?\)':y='\([\s\S]*?\)':format=auto:enable='between\(t\\,5\\,7\)'/);
  });

  it("mixes the overlay clip's audio in via amix, delayed to its start_time_sec", () => {
    const filter = filterOf({});
    expect(filter).toContain("adelay=5000:all=1");
    expect(filter).toMatch(/amix=inputs=2/);
  });

  it("a chroma-keyed overlay clip composites onto the base track itself, not a solid color — real media-backed background (ADR-018)", () => {
    const filter = filterOf({
      chroma_key: { key_color: "#00FF00", tolerance: 0.4, edge_feather: 0.1, spill_suppression: 0.3 },
    });
    // Its background input is the base track's own running video label (v0's concat/transition
    // output), never a `color=...` source the way a standalone chroma-keyed base-track clip gets.
    expect(filter).toContain("colorkey=0x00FF00");
    expect(filter).not.toMatch(/\[color=c=black/);
  });

  it("z-order is video-track array order: a third video track composites on top of the second's own result, not independently onto the base", () => {
    const edl = edlWithBaseAndOverlay({}); // video-1 (base, clip label 0), video-2 (overlay, clip label 1: ovl1)
    edl.tracks.push({
      id: "video-3",
      kind: "video",
      clips: [{ ...clip, id: "ovl2", media_id: "media-2", start_time_sec: 8 }], // clip label 2
    });
    const compiled = compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp");
    const filter = compiled.args[compiled.args.indexOf("-filter_complex") + 1];
    // ovl1 (label "1") is the first overlay processed, so its result is "v1_final"; ovl2 (label
    // "2") must overlay directly onto that exact label, proving true chained layering rather
    // than both independently overlaying onto the base track's own concat/transition output.
    expect(filter).toMatch(/\[v1_final\]\[v2[\s\S]*?\]overlay=/);
  });
});

// ADR-021: track_subject validated and set clip.subject_track since Phase 1 but had no
// render-side behavior at all — the P0 gap this closes.
describe("compileEDL: track_subject render support (ADR-021)", () => {
  const mediaPaths = new Map([["media-1", "/tmp/base.mp4"]]);
  const dimensions = new Map([["media-1", { width: 1000, height: 1000 }]]);
  const faces = new Map([["media-1", [{ track_id: "face-0", frames: [{ time_sec: 0.5, bbox: [0.4, 0.4, 0.2, 0.2] as [number, number, number, number] }] }]]]);

  function edlWithSubjectTrackedClip() {
    const edl = emptyEDL();
    edl.tracks.push({
      id: "video-1",
      kind: "video",
      clips: [{ ...clip, subject_track: { track_id: "face-0", target_type: "face" } }],
    });
    return edl;
  }

  it("compiles a subject-tracked clip through the keyframe/overlay compositing path", () => {
    const compiled = compileEDL(edlWithSubjectTrackedClip(), mediaPaths, "/tmp/out.mp4", "/tmp", "final", new Map(), dimensions, faces);
    const filter = compiled.args[compiled.args.indexOf("-filter_complex") + 1];
    expect(filter).toContain("overlay=x=");
  });

  it("throws a clear error when subject_track is set but no source dimensions were resolved for its media", () => {
    expect(() => compileEDL(edlWithSubjectTrackedClip(), mediaPaths, "/tmp/out.mp4", "/tmp")).toThrow(/no source dimensions were resolved/);
  });

  it("throws a clear error when the referenced face track doesn't exist", () => {
    const edl = edlWithSubjectTrackedClip();
    edl.tracks[0].clips[0].subject_track = { track_id: "no-such-track", target_type: "face" };
    expect(() => compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp", "final", new Map(), dimensions, faces)).toThrow(
      /track_subject references an unknown track/,
    );
  });

  it("an explicit user keyframe on position_x wins over subject_track's synthesized one for that property", () => {
    const edl = edlWithSubjectTrackedClip();
    edl.tracks[0].clips[0].keyframes = [{ property: "position_x", time_sec: 0, value: 999, easing: "linear" }];
    const compiled = compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp", "final", new Map(), dimensions, faces);
    const filter = compiled.args[compiled.args.indexOf("-filter_complex") + 1];
    // The explicit value (999) should appear in the x expression; the synthesized position_y
    // (untouched by the explicit keyframe) still comes from subject_track.
    expect(filter).toContain("999");
  });

  it("does not affect a clip with no subject_track set", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [clip] });
    // No dimensions/faces provided at all — must not throw, since nothing needs them.
    expect(() => compileEDL(edl, mediaPaths, "/tmp/out.mp4", "/tmp")).not.toThrow();
  });
});
