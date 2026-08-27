import "dotenv/config";

export type McpServerConfig = {
  apiBaseUrl: string;
  pat: string;
};

export function loadConfig(): McpServerConfig {
  // Check CLI arguments first (e.g. --token pat_xxx or --url http://...)
  const args = process.argv.slice(2);
  let cliToken: string | undefined;
  let cliUrl: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if ((args[i] === "--token" || args[i] === "-t") && args[i + 1]) {
      cliToken = args[i + 1];
      i++;
    } else if ((args[i] === "--url" || args[i] === "-u") && args[i + 1]) {
      cliUrl = args[i + 1];
      i++;
    }
  }

  const apiBaseUrl =
    cliUrl ?? process.env.API_BASE_URL ?? process.env.REELS_API_URL ?? "http://localhost:4000";

  const pat =
    cliToken ??
    process.env.REELS_PAT ??
    process.env.PERSONAL_ACCESS_TOKEN ??
    process.env.MCP_PAT ??
    "";

  return {
    apiBaseUrl: apiBaseUrl.replace(/\/+$/, ""),
    pat,
  };
}
