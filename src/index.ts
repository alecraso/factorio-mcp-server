#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";
import { startHttpServer } from "./http-server.js";

async function main() {
  const useHttp = process.env.MCP_TRANSPORT === "http" || process.argv.includes("--http");

  if (useHttp) {
    const port = Number(process.env.PORT ?? 8787);
    startHttpServer({ port, authToken: process.env.FACTORIO_MCP_TOKEN });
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
