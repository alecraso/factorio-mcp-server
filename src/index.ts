#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({
  name: "factorio-mcp-server",
  version: "0.1.0",
});

server.registerTool(
  "ping",
  {
    title: "Ping",
    description: "Smoke-test tool: echoes back a message to confirm the server harness is wired up end to end.",
    inputSchema: {
      message: z.string().optional().describe("Text to echo back"),
    },
  },
  async ({ message }) => ({
    content: [
      {
        type: "text",
        text: `pong: ${message ?? "hello from factorio-mcp-server"}`,
      },
    ],
  }),
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  console.error("Fatal error starting factorio-mcp-server:", error);
  process.exit(1);
});
