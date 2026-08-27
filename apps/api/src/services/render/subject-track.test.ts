import { describe, expect, it } from "vitest";
import { SUBJECT_TRACK_ZOOM, SubjectTrackError, synthesizeSubjectTrackKeyframes, type FaceTrack } from "./subject-track.js";

const baseParams = {
  ref: { track_id: "face-0", target_type: "face" as const },
  clipInPointSec: 0,
  clipOutPointSec: 10,
  canvasWidth: 1000,
  canvasHeight: 1000,
  sourceWidth: 1000,
  sourceHeight: 1000,
};

describe("synthesizeSubjectTrackKeyframes", () => {
  it("throws when the referenced track doesn't exist", () => {
    expect(() => synthesizeSubjectTrackKeyframes({ ...baseParams, faceTracks: [] })).toThrow(SubjectTrackError);
  });

  it("throws when the track has no detections within the clip's trimmed range", () => {
    const faceTracks: FaceTrack[] = [{ track_id: "face-0", frames: [{ time_sec: 20, bbox: [0.4, 0.4, 0.2, 0.2] }] }];
    expect(() => synthesizeSubjectTrackKeyframes({ ...baseParams, faceTracks })).toThrow(SubjectTrackError);
  });

  it("centers a dead-center face by shifting exactly half the zoom overflow", () => {
    // Square source, square canvas, fitScale=1 -> scaledW=scaledH=1000*1.3=1300. A face
    // centered at (0.5,0.5) needs the overlay shifted by -(1300-1000)/2 = -150 on both axes to
    // stay centered on the canvas.
    const faceTracks: FaceTrack[] = [{ track_id: "face-0", frames: [{ time_sec: 1, bbox: [0.4, 0.4, 0.2, 0.2] }] }];
    const keyframes = synthesizeSubjectTrackKeyframes({ ...baseParams, faceTracks });

    const posX = keyframes.find((k) => k.property === "position_x");
    const posY = keyframes.find((k) => k.property === "position_y");
    expect(posX?.value).toBeCloseTo(-150, 5);
    expect(posY?.value).toBeCloseTo(-150, 5);
  });

  it("clamps panning so the zoomed clip never leaves the canvas uncovered", () => {
    // Face near the right/bottom edge — an unclamped pan would shift the overlay's left edge
    // past the canvas's left edge on the opposite side, showing background there.
    const faceTracks: FaceTrack[] = [{ track_id: "face-0", frames: [{ time_sec: 1, bbox: [0.85, 0.85, 0.1, 0.1] }] }];
    const keyframes = synthesizeSubjectTrackKeyframes({ ...baseParams, faceTracks });

    const posX = keyframes.find((k) => k.property === "position_x")!;
    const posY = keyframes.find((k) => k.property === "position_y")!;
    // scaledW = 1300, canvas 1000 -> valid x range is [1000-1300, 0] = [-300, 0]
    expect(posX.value).toBeGreaterThanOrEqual(-300);
    expect(posX.value).toBeLessThanOrEqual(0);
    expect(posY.value).toBeGreaterThanOrEqual(-300);
    expect(posY.value).toBeLessThanOrEqual(0);
  });

  it("converts frame timestamps to clip-local time (subtracts in_point_sec)", () => {
    const faceTracks: FaceTrack[] = [{ track_id: "face-0", frames: [{ time_sec: 7, bbox: [0.4, 0.4, 0.2, 0.2] }] }];
    const keyframes = synthesizeSubjectTrackKeyframes({ ...baseParams, clipInPointSec: 5, clipOutPointSec: 10, faceTracks });

    const posX = keyframes.find((k) => k.property === "position_x");
    expect(posX?.time_sec).toBeCloseTo(2, 5); // 7 - 5
  });

  it("excludes frames outside the clip's trimmed range, keeps ones inside it", () => {
    const faceTracks: FaceTrack[] = [
      {
        track_id: "face-0",
        frames: [
          { time_sec: 1, bbox: [0.4, 0.4, 0.2, 0.2] }, // before in_point_sec
          { time_sec: 4, bbox: [0.4, 0.4, 0.2, 0.2] }, // inside [3, 8)
          { time_sec: 9, bbox: [0.4, 0.4, 0.2, 0.2] }, // after out_point_sec
        ],
      },
    ];

    const keyframes = synthesizeSubjectTrackKeyframes({
      ...baseParams,
      clipInPointSec: 3,
      clipOutPointSec: 8,
      faceTracks,
    });

    const positionXKeyframes = keyframes.filter((k) => k.property === "position_x");
    expect(positionXKeyframes).toHaveLength(1);
    expect(positionXKeyframes[0].time_sec).toBeCloseTo(1, 5); // 4 - 3
  });

  it("always includes exactly one constant scale keyframe at SUBJECT_TRACK_ZOOM", () => {
    const faceTracks: FaceTrack[] = [{ track_id: "face-0", frames: [{ time_sec: 1, bbox: [0.4, 0.4, 0.2, 0.2] }] }];
    const keyframes = synthesizeSubjectTrackKeyframes({ ...baseParams, faceTracks });

    const scaleKeyframes = keyframes.filter((k) => k.property === "scale");
    expect(scaleKeyframes).toHaveLength(1);
    expect(scaleKeyframes[0].value).toBe(SUBJECT_TRACK_ZOOM);
    expect(scaleKeyframes[0].time_sec).toBe(0);
  });

  it("produces one position_x/position_y pair per in-range frame, sorted by time", () => {
    const faceTracks: FaceTrack[] = [
      {
        track_id: "face-0",
        frames: [
          { time_sec: 3, bbox: [0.5, 0.5, 0.1, 0.1] },
          { time_sec: 1, bbox: [0.4, 0.4, 0.1, 0.1] },
          { time_sec: 2, bbox: [0.45, 0.45, 0.1, 0.1] },
        ],
      },
    ];
    const keyframes = synthesizeSubjectTrackKeyframes({ ...baseParams, faceTracks });
    const positionXKeyframes = keyframes.filter((k) => k.property === "position_x");
    expect(positionXKeyframes.map((k) => k.time_sec)).toEqual([1, 2, 3]);
  });
});
