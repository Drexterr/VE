import { describe, expect, it } from "vitest";
import { InstagramOEmbedClient, StubReferenceMetadataClient } from "./metadata-client.js";

describe("InstagramOEmbedClient", () => {
  it("fails closed (returns null) for a non-Instagram URL without making a network call", async () => {
    const client = new InstagramOEmbedClient("fake-token");
    const result = await client.resolveOfficialMedia("https://example.com/some-video");
    expect(result).toBeNull();
  });
});

describe("StubReferenceMetadataClient", () => {
  it("resolves to the configured fixture URL, proving the pipeline mechanics without live credentials", async () => {
    const client = new StubReferenceMetadataClient("http://localhost:8899/fixture.mp4");
    const result = await client.resolveOfficialMedia("https://instagram.com/reel/anything");
    expect(result).toEqual({ mediaUrl: "http://localhost:8899/fixture.mp4", platform: "stub" });
  });

  it("fails closed when no fixture URL is configured", async () => {
    const client = new StubReferenceMetadataClient("");
    expect(await client.resolveOfficialMedia("https://instagram.com/reel/anything")).toBeNull();
  });
});
