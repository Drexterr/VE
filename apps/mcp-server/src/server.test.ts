import { describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "./client.js";
import { loadConfig } from "./config.js";
import { createReelsMcpServer } from "./server.js";
import { McpSession } from "./session.js";

describe("Reels MCP Server", () => {
  describe("Config Loader", () => {
    it("loads defaults and respects environment variables", () => {
      const originalPat = process.env.REELS_PAT;
      const originalUrl = process.env.API_BASE_URL;

      process.env.REELS_PAT = "pat_env_test";
      process.env.API_BASE_URL = "http://localhost:4500/";

      const config = loadConfig();
      expect(config.pat).toBe("pat_env_test");
      expect(config.apiBaseUrl).toBe("http://localhost:4500");

      process.env.REELS_PAT = originalPat;
      process.env.API_BASE_URL = originalUrl;
    });
  });

  describe("McpSession", () => {
    it("manages active project ID across turns", () => {
      const session = new McpSession();
      expect(session.getActiveProjectId()).toBeNull();
      expect(() => session.resolveProjectId()).toThrow("No project selected");

      session.setActiveProjectId("proj-123");
      expect(session.getActiveProjectId()).toBe("proj-123");
      expect(session.resolveProjectId()).toBe("proj-123");

      // Explicit project_id overrides session active project
      expect(session.resolveProjectId("proj-456")).toBe("proj-456");
    });
  });

  describe("ApiClient", () => {
    it("attaches Bearer PAT to headers", async () => {
      const client = new ApiClient("http://api.test", "pat_test_secret");

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => [{ id: "proj-1", name: "Demo" }],
      });
      global.fetch = mockFetch;

      const projects = await client.listProjects();
      expect(projects).toEqual([{ id: "proj-1", name: "Demo" }]);
      expect(mockFetch).toHaveBeenCalledWith(
        "http://api.test/projects",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer pat_test_secret",
            "Content-Type": "application/json",
          }),
        }),
      );
    });

    it("throws ApiError when unauthenticated", async () => {
      const client = new ApiClient("http://api.test", "");
      await expect(client.listProjects()).rejects.toThrow(ApiError);
    });

    it("maps 403 status to UNAUTHORIZED ApiError", async () => {
      const client = new ApiClient("http://api.test", "pat_test_secret");
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({ error: "forbidden" }),
      });

      await expect(client.getProject("other-user-proj")).rejects.toThrow(ApiError);
      try {
        await client.getProject("other-user-proj");
      } catch (err: any) {
        expect(err.status).toBe(403);
        expect(err.code).toBe("UNAUTHORIZED");
        expect(err.message).toBe("forbidden");
      }
    });

    it("sends reasoning but no actor field on patchEdl — actor is derived server-side from the PAT, never client-supplied", async () => {
      const client = new ApiClient("http://api.test", "pat_test_secret");
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ edl: { version: 1, tracks: [] }, edlVersionId: "ver-1" }),
      });
      global.fetch = mockFetch;

      const op = { tool: "remove_clip", clip_id: "clip-1" };
      const reasoning = "Remove low quality b-roll shot";

      const res = await client.patchEdl("proj-1", op, reasoning);
      expect(res.edlVersionId).toBe("ver-1");

      expect(mockFetch).toHaveBeenCalledWith(
        "http://api.test/projects/proj-1/edl",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ operation: op, reasoning }),
        }),
      );
    });
  });

  describe("Server Initialization", () => {
    it("creates server instance and registers tools", () => {
      const instance = createReelsMcpServer({
        apiBaseUrl: "http://localhost:4000",
        pat: "pat_test_token",
      });

      expect(instance.server).toBeDefined();
      expect(instance.client).toBeDefined();
      expect(instance.session).toBeDefined();
    });
  });
});
