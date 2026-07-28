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

  it("compiles speed_ramp to an average-speed setpts/atempo pair on both video and audio", () => {
    const edl = edlWithOneClip();
    edl.tracks[0].clips[0] = { ...clip, effects: [{ type: "speed_ramp", curve: [{ time_sec: 0, speed: 2 }] }] };
    const filter = filterOf(edl);
    expect(filter).toContain("setpts=(1/2)*PTS");
    expect(filter).toContain("atempo=2.0000");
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
