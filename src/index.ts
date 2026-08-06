#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";
import { startHttpServer } from "./http-server.js";

async function main() {
  const useHttp = process.env.MCP_TRANSPORT === "http" || process.argv.includes("--http");

  if (useHttp) {
    const port = Number(process.env.PORT ?? 8787);
    const publicUrl = process.env.MCP_PUBLIC_URL;
    if (!publicUrl) {
      throw new Error(
        "MCP_PUBLIC_URL is required in http mode — the externally-reachable HTTPS origin this server " +
          'is actually served under (e.g. "https://your-app.fly.dev", or a custom domain). OAuth ' +
          "metadata and redirect URIs are advertised from this value, so it must be the real public " +
          "origin, not localhost.",
      );
    }
    const oauthDbPath = process.env.OAUTH_DB_PATH ?? "./data/oauth.db";
    startHttpServer({ port, publicUrl, oauthDbPath });
    return;
  }

  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  console.error("Fatal error starting factorio-mcp-server:", error);
  process.exit(1);
});
