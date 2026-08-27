import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ApiClient } from "./client.js";
import type { McpServerConfig } from "./config.js";
import { McpSession } from "./session.js";
import { registerMutationTools } from "./tools/mutation.js";
import { registerReadTools } from "./tools/read.js";
import { registerRenderTools } from "./tools/render.js";

export type ReelsMcpServerInstance = {
  server: McpServer;
  client: ApiClient;
  session: McpSession;
};

export function createReelsMcpServer(config: McpServerConfig): ReelsMcpServerInstance {
  const server = new McpServer({
    name: "reels-editor",
    version: "0.1.0",
  });

  const client = new ApiClient(config.apiBaseUrl, config.pat);
  const session = new McpSession();

  registerReadTools(server, client, session);
  registerMutationTools(server, client, session);
  registerRenderTools(server, client, session);

  return { server, client, session };
}
