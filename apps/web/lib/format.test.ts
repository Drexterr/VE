import { describe, expect, it } from "vitest";
import { formatBytes, formatDurationSec, formatMs } from "./format.js";

describe("formatBytes", () => {
  it("shows raw bytes under 1KB", () => {
    expect(formatBytes(500)).toBe("500 B");
  });

  it("shows MB for a typical render size", () => {
    expect(formatBytes(2_500_000)).toBe("2.4 MB");
  });

  it("shows GB for a large file", () => {
    expect(formatBytes(1_500_000_000)).toBe("1.4 GB");
  });
});

describe("formatDurationSec", () => {
  it("shows seconds only under a minute", () => {
    expect(formatDurationSec(22.5)).toBe("22.5s");
  });

  it("shows minutes and seconds over a minute", () => {
    expect(formatDurationSec(95)).toBe("1m 35.0s");
  });
});

describe("formatMs", () => {
  it("shows raw ms under a second", () => {
    expect(formatMs(680)).toBe("680ms");
  });

  it("shows seconds over a second", () => {
    expect(formatMs(4200)).toBe("4.2s");
  });
});
