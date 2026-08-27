import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ApiClient } from "../client.js";
import type { McpSession } from "../session.js";

export function registerReadTools(
  server: McpServer,
  client: ApiClient,
  session: McpSession,
): void {
  // list_projects
  server.tool(
    "list_projects",
    "List all video editing projects owned by the authenticated user.",
    {},
    async () => {
      try {
        const projects = await client.listProjects();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(projects, null, 2),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to list projects: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // use_project
  server.tool(
    "use_project",
    "Set the active project for the current MCP session. Subsequent tool calls can omit project_id once set.",
    {
      project_id: z.string().describe("The ID of the project to activate"),
    },
    async ({ project_id }) => {
      try {
        const project = await client.getProject(project_id);
        session.setActiveProjectId(project_id);
        return {
          content: [
            {
              type: "text",
              text: `Active project set to: "${project.name}" (ID: ${project.id})`,
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to set active project: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // get_project
  server.tool(
    "get_project",
    "Get metadata and details for a specific project.",
    {
      project_id: z
        .string()
        .optional()
        .describe("The project ID to retrieve. Defaults to the active project if omitted."),
    },
    async ({ project_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const project = await client.getProject(resolvedId);
        return {
          content: [{ type: "text", text: JSON.stringify(project, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to get project: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // get_edl
  server.tool(
    "get_edl",
    "Retrieve the current Edit Decision List (EDL) structure for a project, including tracks, clips, in/out points, keyframes, transitions, and effects.",
    {
      project_id: z
        .string()
        .optional()
        .describe("The project ID to get the EDL for. Defaults to the active project if omitted."),
    },
    async ({ project_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const edl = await client.getEdl(resolvedId);
        return {
          content: [{ type: "text", text: JSON.stringify(edl, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to get EDL: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // get_edl_history
  server.tool(
    "get_edl_history",
    "Retrieve the version history and transparency log of all past edits made on the project, including the actor (agent, user, mcp), operation arguments, and reasoning.",
    {
      project_id: z
        .string()
        .optional()
        .describe("The project ID. Defaults to the active project if omitted."),
    },
    async ({ project_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const history = await client.getEdlHistory(resolvedId);
        return {
          content: [{ type: "text", text: JSON.stringify(history, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to get EDL history: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // revert_edl
  server.tool(
    "revert_edl",
    "Revert the project's timeline to a previous EDL version (undo/redo).",
    {
      edl_version_id: z.string().describe("The target EDL version ID to restore"),
      project_id: z
        .string()
        .optional()
        .describe("The project ID. Defaults to the active project if omitted."),
    },
    async ({ edl_version_id, project_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.revertEdl(resolvedId, edl_version_id);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to revert EDL: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // list_media
  server.tool(
    "list_media",
    "List all uploaded media files in a project with their duration, processing status, and preview/proxy URLs.",
    {
      project_id: z
        .string()
        .optional()
        .describe("The project ID. Defaults to the active project if omitted."),
    },
    async ({ project_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const media = await client.listMedia(resolvedId);
        return {
          content: [{ type: "text", text: JSON.stringify(media, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to list media: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // get_media
  server.tool(
    "get_media",
    "Get detailed metadata and preview URLs for a specific media item.",
    {
      media_id: z.string().describe("The media ID to retrieve"),
    },
    async ({ media_id }) => {
      try {
        const media = await client.getMedia(media_id);
        return {
          content: [{ type: "text", text: JSON.stringify(media, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to get media: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // get_media_analysis
  server.tool(
    "get_media_analysis",
    "Retrieve rich ML analysis for a media item, including spoken transcript with word timings, shot scene boundaries, visual content tags per scene (talking_head, action, static, b_roll), detected audio beat grid, and face tracks.",
    {
      media_id: z.string().describe("The media ID to retrieve analysis for"),
    },
    async ({ media_id }) => {
      try {
        const analysis = await client.getMediaAnalysis(media_id);
        return {
          content: [{ type: "text", text: JSON.stringify(analysis, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to get media analysis: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // list_presets
  server.tool(
    "list_presets",
    "List all available Reels editing presets (pacing templates, caption styles, transition packs, framing).",
    {},
    async () => {
      try {
        const presets = await client.listPresets();
        return {
          content: [{ type: "text", text: JSON.stringify(presets, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to list presets: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // list_reference_profiles
  server.tool(
    "list_reference_profiles",
    "List structural pacing, cut timing, and rhythm profiles extracted from reference videos in this project.",
    {
      project_id: z
        .string()
        .optional()
        .describe("The project ID. Defaults to the active project if omitted."),
    },
    async ({ project_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const profiles = await client.listReferenceProfiles(resolvedId);
        return {
          content: [{ type: "text", text: JSON.stringify(profiles, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to list reference profiles: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );
}
