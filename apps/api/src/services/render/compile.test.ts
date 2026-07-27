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
