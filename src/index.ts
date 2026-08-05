#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { lookupRecipe, lookupPrototype, searchPrototype } from "./data-layer/index.js";
import { summarizeRecipe } from "./data-layer/summary.js";
import { calculateRatio } from "./data-layer/ratio.js";
import { calculateProductionChain } from "./data-layer/chain.js";
import { lookupApi } from "./api-docs/index.js";
import { decodeBlueprintString, encodeBlueprintString } from "./blueprint/codec.js";
import { fetchBlueprintFromUrl } from "./blueprint/sources.js";
import { listMods, getMod } from "./mod-portal/index.js";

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
      "(ingredients, results, category, etc.), tagged with which Factorio version/mods it reflects. " +
      "For a curated, human-readable view (description, Made in, Unlocked by, Recycling recipe — " +
      "matching the in-game Factoriopedia panel), use summarize_recipe instead; this tool is for " +
      "when the full raw prototype is actually needed.",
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
  "summarize_recipe",
  {
    title: "Summarize recipe",
    description:
      "Curated, Factoriopedia-style view of a Factorio recipe: display name, description, " +
      "ingredients/products, crafting time, which buildings it can be made in, what technology " +
      "unlocks it, its recycling recipe (if any), and — for items that place a tile — what tiles " +
      "it can be placed on. Cross-references data.raw and locale data so the caller doesn't have " +
      "to. Prefer this over lookup_recipe/lookup_prototype for everyday recipe questions.",
    inputSchema: {
      name: z.string().describe('Recipe internal name, e.g. "foundation"'),
    },
  },
  async ({ name }) => {
    const summary = await summarizeRecipe(name);
    return {
      content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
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

server.registerTool(
  "lookup_api",
  {
    title: "Lookup API docs",
    description:
      "Look up a Factorio Lua API name (a LuaXxx runtime class, a runtime concept, a prototype " +
      'type like "RecipePrototype", or a prototype helper type) across the official runtime-api.json ' +
      "and prototype-api.json docs from lua-api.factorio.com. A name can appear in more than one " +
      "section; all matches are returned, tagged with which doc/section each came from and the " +
      "Factorio version those docs reflect.",
    inputSchema: {
      name: z.string().describe('API name, e.g. "LuaEntity", "RecipePrototype", "ItemIDAndCount"'),
    },
  },
  async ({ name }) => {
    const result = await lookupApi(name);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  },
);

server.registerTool(
  "fetch_blueprint",
  {
    title: "Fetch blueprint",
    description:
      "Fetches a blueprint string from a supported hosting site URL (factorioprints.com, " +
      "factoriobin.com) and decodes it into JSON. For a raw blueprint string you already have, " +
      "use decode_blueprint instead.",
    inputSchema: {
      url: z.string().describe("A factorioprints.com or factoriobin.com blueprint page URL"),
    },
  },
  async ({ url }) => {
    const { blueprintString, site } = await fetchBlueprintFromUrl(url);
    const decoded = decodeBlueprintString(blueprintString);
    return {
      content: [{ type: "text", text: JSON.stringify({ site, decoded }, null, 2) }],
    };
  },
);

server.registerTool(
  "decode_blueprint",
  {
    title: "Decode blueprint",
    description:
      "Decodes a raw Factorio blueprint string (the kind copied from in-game, starting with a " +
      "version digit) into its JSON representation.",
    inputSchema: {
      blueprintString: z.string().describe("Raw blueprint string, e.g. starting with \"0eNq...\""),
    },
  },
  async ({ blueprintString }) => {
    const decoded = decodeBlueprintString(blueprintString);
    return {
      content: [{ type: "text", text: JSON.stringify(decoded, null, 2) }],
    };
  },
);

server.registerTool(
  "encode_blueprint",
  {
    title: "Encode blueprint",
    description:
      "Encodes a blueprint JSON object (with a top-level \"blueprint\" or \"blueprint_book\" key) " +
      "into a raw Factorio blueprint string that can be pasted into the game.",
    inputSchema: {
      blueprint: z
        .record(z.string(), z.unknown())
        .describe('Blueprint JSON, e.g. { "blueprint": { ... } } or { "blueprint_book": { ... } }'),
    },
  },
  async ({ blueprint }) => {
    const blueprintString = encodeBlueprintString(blueprint);
    return {
      content: [{ type: "text", text: blueprintString }],
    };
  },
);

server.registerTool(
  "list_mods",
  {
    title: "List mods",
    description:
      "Lists mods from the official Factorio mod portal (mods.factorio.com). `query` and " +
      "`category` are best-effort, applied only to the fetched page of results (case-insensitive " +
      "substring match for query) — the portal's real relevance-ranked search requires an " +
      "authenticated factorio.com account, which this read-only tool intentionally doesn't use. " +
      "Pass a larger pageSize for a better chance of matching what you're looking for.",
    inputSchema: {
      query: z.string().optional().describe("Best-effort substring filter against name/title/summary"),
      category: z.string().optional().describe('Filter by exact category, e.g. "utilities"'),
      namelist: z.array(z.string()).optional().describe("Return only these exact mod names"),
      hideDeprecated: z.boolean().optional(),
      factorioVersion: z.string().optional().describe('e.g. "2.1.12" — marks incompatible mods deprecated'),
      sort: z.enum(["name", "created_at", "updated_at"]).optional(),
      sortOrder: z.enum(["asc", "desc"]).optional(),
      page: z.number().int().positive().optional(),
      pageSize: z.union([z.number().int().positive(), z.literal("max")]).optional(),
    },
  },
  async (options) => ({
    content: [{ type: "text", text: JSON.stringify(await listMods(options), null, 2) }],
  }),
);

server.registerTool(
  "get_mod",
  {
    title: "Get mod",
    description:
      "Fetches details for a single mod from the mod portal by its exact name. Set full=true for " +
      "changelog, full description, and complete release history; omit for the shorter summary.",
    inputSchema: {
      name: z.string().describe('Mod name (the "name" field, not the display title)'),
      full: z.boolean().optional(),
    },
  },
  async ({ name, full }) => ({
    content: [{ type: "text", text: JSON.stringify(await getMod(name, full), null, 2) }],
  }),
);

server.registerTool(
  "calculate_ratio",
  {
    title: "Calculate production ratio",
    description:
      "Production ratio for a single recipe at a target output rate: how many crafting machines " +
      "are needed, and the resulting ingredient/byproduct consumption rates. Auto-picks the " +
      "highest-crafting-speed compatible machine unless one is named. Module and beacon effects " +
      "stack per Factorio's own rule (summed, then applied); beacon math uses the real per-count " +
      "profile array from the beacon prototype, not an approximation. Single-recipe only for " +
      "now — doesn't chain down through ingredient recipes. Normal quality only. For recipes with " +
      "more than one result (e.g. kovarex-enrichment-process producing both uranium-235 and " +
      "uranium-238), the target rate applies to the recipe's main_product by default, or the " +
      "result literally named the same as the recipe, or otherwise its first-listed result — check " +
      "the returned targetResult, or pass targetResultName to be explicit.",
    inputSchema: {
      recipeName: z.string().describe('Recipe internal name, e.g. "quantum-processor"'),
      targetRatePerSecond: z.number().positive().describe("Desired output rate of the targeted result, per second"),
      targetResultName: z
        .string()
        .optional()
        .describe("Which result to target the rate against, for multi-result recipes; auto-resolved if omitted"),
      machineName: z.string().optional().describe("Crafting machine to use; auto-picked (highest crafting_speed) if omitted"),
      moduleNames: z.array(z.string()).optional().describe("Modules slotted into the crafting machine"),
      beaconCount: z.number().int().nonnegative().optional().describe("Beacons affecting each machine (uniform assumption)"),
      beaconModuleName: z.string().optional().describe("Module slotted into each beacon; required if beaconCount > 0"),
    },
  },
  async (options) => ({
    content: [{ type: "text", text: JSON.stringify(await calculateRatio(options), null, 2) }],
  }),
);

server.registerTool(
  "calculate_production_chain",
  {
    title: "Calculate full production chain",
    description:
      "Expands a recipe's ingredients recursively down through their own producing recipes (or " +
      "mining drills / fluid pumps for raw resources) to a target output rate — e.g. \"1 Foundation/sec\" " +
      "resolved all the way down to raw ores and fluids, not just the direct ingredient list. Returns a " +
      "flat, root-first list of nodes; group by each node's `depth` for a tiered build order. A shared " +
      "ingredient needed by more than one branch (e.g. an intermediate used in two different products) " +
      "is a single aggregated node with its total rate summed across every branch, never duplicated per " +
      "branch. Every level auto-picks its own machine/drill/pump the same way calculate_ratio does with " +
      "no machine override, so this doesn't support per-level modules or beacons — use calculate_ratio " +
      "for tuning a specific recipe once you know which one matters. Recycling recipes are excluded " +
      "entirely from ingredient resolution to avoid the cyclic complexity they'd introduce; when an " +
      "ingredient has more than one non-recycling producer recipe, one is auto-picked (preferring the " +
      "one where it's the main product, not an incidental byproduct) and the rest are listed under " +
      "`alternateRecipes` — pass recipeSelections to force a specific one. A node with `kind: " +
      "\"unresolved\"` has no known recipe or resource producer in the data (e.g. Gleba's yumako, which " +
      "is farmed rather than crafted or mined). Rare genuine cycles elsewhere in the data are broken " +
      "with a best-effort rate and flagged `approximate: true` rather than silently dropped.",
    inputSchema: {
      recipeName: z.string().describe('Recipe internal name, e.g. "foundation"'),
      targetRatePerSecond: z.number().positive().describe("Desired output rate of the targeted result, per second"),
      targetResultName: z
        .string()
        .optional()
        .describe("Which of the root recipe's results to target, for multi-result recipes; auto-resolved if omitted"),
      maxDepth: z.number().int().positive().optional().describe("Safety guard against runaway/cyclic expansion. Default 15"),
      recipeSelections: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          'Force a specific producing recipe for an ingredient, keyed by "type:name" (e.g. "fluid:petroleum-gas"), when more than one recipe produces it',
        ),
    },
  },
  async (options) => ({
    content: [{ type: "text", text: JSON.stringify(await calculateProductionChain(options), null, 2) }],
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
