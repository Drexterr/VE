#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { createReelsMcpServer } from "./server.js";

async function main() {
  const config = loadConfig();
  const { server } = createReelsMcpServer(config);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Stdio MCP servers must write diagnostics only to stderr; stdout is reserved for JSON-RPC
  console.error("Reels MCP server running on stdio");
  console.error(`Target API: ${config.apiBaseUrl}`);
  console.error(`PAT configured: ${config.pat ? "yes" : "no (tools requiring auth will fail)"}`);
}

main().catch((err) => {
  console.error("Fatal error in Reels MCP server:", err);
  process.exit(1);
});
