import { describe, expect, it } from "vitest";
import { buildDownloadFilename } from "./download-filename.js";

describe("buildDownloadFilename", () => {
  it("builds a 'final' filename for a non-preview render", () => {
    const name = buildDownloadFilename("My Reel", { export_settings: {}, created_at: "2026-07-28T12:00:00Z" });
    expect(name).toBe("My Reel-final-2026-07-28.mp4");
  });

  it("builds a 'preview' filename when export_settings.preview is true", () => {
    const name = buildDownloadFilename("My Reel", { export_settings: { preview: true }, created_at: "2026-07-28T12:00:00Z" });
    expect(name).toBe("My Reel-preview-2026-07-28.mp4");
  });
});
