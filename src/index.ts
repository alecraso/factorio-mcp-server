#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { lookupRecipe, lookupPrototype, searchPrototype } from "./data-layer/index.js";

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

server.registerTool(
  "lookup_recipe",
  {
    title: "Lookup recipe",
    description:
      "Look up a Factorio recipe by internal name and return its raw prototype data " +
      "(ingredients, results, category, etc.), tagged with which Factorio version/mods it reflects.",
    inputSchema: {
      name: z.string().describe('Recipe internal name, e.g. "iron-gear-wheel"'),
    },
  },
  async ({ name }) => {
    const { source, recipe } = await lookupRecipe(name);
    return {
      content: [{ type: "text", text: JSON.stringify({ source, recipe }, null, 2) }],
    };
  },
);

server.registerTool(
  "lookup_prototype",
  {
    title: "Lookup prototype",
    description:
      "Look up any Factorio prototype by its data.raw type and internal name " +
      '(e.g. type "beacon", name "beacon"), tagged with which Factorio version/mods it reflects. ' +
      "Use search_prototype first if you don't know the type.",
    inputSchema: {
      type: z.string().describe('Prototype type, e.g. "item", "recipe", "module", "technology"'),
      name: z.string().describe("Prototype internal name"),
    },
  },
  async ({ type, name }) => {
    const { source, prototype } = await lookupPrototype(type, name);
    return {
      content: [{ type: "text", text: JSON.stringify({ source, prototype }, null, 2) }],
    };
  },
);

server.registerTool(
  "search_prototype",
  {
    title: "Search prototype",
    description:
      "Find which data.raw type(s) a prototype internal name belongs to. Useful before " +
      "calling lookup_prototype when the type isn't already known.",
    inputSchema: {
      name: z.string().describe("Prototype internal name to search for"),
    },
  },
  async ({ name }) => {
    const { source, matches } = await searchPrototype(name);
    return {
      content: [{ type: "text", text: JSON.stringify({ source, matches }, null, 2) }],
    };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  console.error("Fatal error starting factorio-mcp-server:", error);
  process.exit(1);
});
