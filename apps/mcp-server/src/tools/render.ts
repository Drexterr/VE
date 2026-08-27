import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ApiClient } from "../client.js";
import type { McpSession } from "../session.js";

export function registerRenderTools(
  server: McpServer,
  client: ApiClient,
  session: McpSession,
): void {
  // render_preview
  server.tool(
    "render_preview",
    "Trigger a fast, cost-efficient 9:16 preview render of the current project EDL. Returns the render job ID and initial status.",
    {
      project_id: z
        .string()
        .optional()
        .describe("The project ID. Defaults to the active project if omitted."),
    },
    async ({ project_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const job = await client.createRender(resolvedId, { preview: true });
        return {
          content: [{ type: "text", text: JSON.stringify(job, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to create preview render: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // render_final
  server.tool(
    "render_final",
    "Trigger a full-quality final export render of the current project EDL. Returns the render job ID and initial status.",
    {
      project_id: z
        .string()
        .optional()
        .describe("The project ID. Defaults to the active project if omitted."),
      export_settings: z
        .record(z.unknown())
        .optional()
        .describe("Optional export configuration overrides (e.g. resolution, bitrate)."),
    },
    async ({ project_id, export_settings }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const job = await client.createRender(resolvedId, { preview: false, ...(export_settings ?? {}) });
        return {
          content: [{ type: "text", text: JSON.stringify(job, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to create final render: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // get_render_status
  server.tool(
    "get_render_status",
    "Check the status, progress percentage, stage, and download URL of an existing render job.",
    {
      render_id: z.string().describe("The ID of the render job to inspect"),
    },
    async ({ render_id }) => {
      try {
        const job = await client.getRender(render_id);
        return {
          content: [{ type: "text", text: JSON.stringify(job, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to get render status: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // cancel_render
  server.tool(
    "cancel_render",
    "Request cooperative cancellation of a queued or in-progress render job (ADR-024). Halts FFmpeg encoding and issues an exact-once credit refund.",
    {
      render_id: z.string().describe("The ID of the render job to cancel"),
    },
    async ({ render_id }) => {
      try {
        const job = await client.cancelRender(render_id);
        return {
          content: [{ type: "text", text: JSON.stringify(job, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to cancel render: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );

  // retry_render
  server.tool(
    "retry_render",
    "Retry a failed render job with clean slate reset and credit safety guarantees (ADR-024). Reuses the exact EDL version that failed.",
    {
      render_id: z.string().describe("The ID of the failed render job to retry"),
    },
    async ({ render_id }) => {
      try {
        const job = await client.retryRender(render_id);
        return {
          content: [{ type: "text", text: JSON.stringify(job, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to retry render: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    },
  );
}
