import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { lookupRecipe, lookupPrototype, searchPrototype, listPrototypesOfType } from "./data-layer/index.js";
import { summarizeRecipe } from "./data-layer/summary.js";
import { calculateRatio } from "./data-layer/ratio.js";
import { calculateProductionChain } from "./data-layer/chain.js";
import { listRecipesConsuming, listRecipesMadeIn, listSpoilageChains } from "./data-layer/recipe-queries.js";
import { listPlanetResources, listAllPlanetResources } from "./data-layer/planets.js";
import { lookupApi } from "./api-docs/index.js";
import { searchChangelog } from "./changelog/index.js";
import { decodeBlueprintString, encodeBlueprintString } from "./blueprint/codec.js";
import { fetchBlueprintFromUrl } from "./blueprint/sources.js";
import { listMods, getMod } from "./mod-portal/index.js";
import { instrumentToolRegistration } from "./tool-tracing.js";

/**
 * Builds a fresh, fully-registered McpServer instance. A factory rather than
 * a module-level singleton because the HTTP transport (unlike stdio) needs a
 * new server+transport pair per request in stateless mode — all the actual
 * state (data.raw cache, locale cache) lives in the data-layer singletons
 * these tools call into, not on the McpServer instance itself, so creating
 * many of these is cheap.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: "factorio-mcp-server",
      version: "0.1.0",
    },
    {
      instructions:
        "Recipe/prototype tools pull from a local Factorio install when one is available, or " +
        "otherwise fall back to a vendored static data.raw snapshot pinned to a specific version " +
        "(vanilla + Space Age, no mods) — check each response's `source` field (`kind`, " +
        "`factorioVersion`, `pinnedTag`) before assuming data matches the requester's actual game " +
        "version or mod list. Static-mode responses always have `displayName: null` (no locale " +
        "data is vendored); only a live install resolves display text.",
    },
  );

  instrumentToolRegistration(server);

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
        "Use search_prototype first if you don't know the type. Item prototypes that spoil (e.g. " +
        "Gleba's iron-bacteria) carry spoil_ticks/spoil_result fields directly in the raw data — see " +
        "list_spoilage_chains to discover them without knowing a name first. Some prototypes (a " +
        "procession's timeline, a large entity) run tens of KB — pass fields to get back just the " +
        "named top-level keys instead of the whole object; the response's availableFields then lists " +
        "every key that actually exists so you know what else you could ask for.",
      inputSchema: {
        type: z.string().describe('Prototype type, e.g. "item", "recipe", "module", "technology"'),
        name: z.string().describe("Prototype internal name"),
        fields: z.array(z.string()).optional().describe('Only return these top-level keys, e.g. ["timeline"]. Omit for the full object.'),
      },
    },
    async ({ type, name, fields }) => {
      const result = await lookupPrototype(type, name, { fields });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "search_prototype",
    {
      title: "Search prototype",
      description:
        "Find which data.raw type(s) a prototype internal name belongs to. Default mode is an exact " +
        'name match. Pass mode: "substring" for fuzzy discovery — a case-insensitive substring match ' +
        'against every prototype name across all types (e.g. name: "casting" on Vulcanus\'s Foundry ' +
        "recipes) — useful when you don't know the exact internal name, or when list_recipes_consuming/" +
        "list_recipes_made_in aren't the right angle. Results are capped (default 200, set `limit`); " +
        "check `truncated` if you need more and can narrow the query.",
      inputSchema: {
        name: z.string().describe("Prototype internal name (exact mode) or substring to search for (substring mode)"),
        mode: z.enum(["exact", "substring"]).optional().describe('Defaults to "exact"'),
        limit: z.number().int().positive().optional().describe("Caps result count in substring mode. Default 200"),
      },
    },
    async ({ name, mode, limit }) => {
      const { source, matches, truncated } = await searchPrototype(name, { mode, limit });
      return {
        content: [{ type: "text", text: JSON.stringify({ source, matches, truncated }, null, 2) }],
      };
    },
  );

  server.registerTool(
    "list_prototypes_of_type",
    {
      title: "List prototypes of type",
      description:
        'Every prototype name of a given data.raw type — e.g. every "procession" definition (Factorio\'s ' +
        "planet-approach/departure cinematic system), every space-connection, every quality tier. Use this " +
        "to browse all existing examples of a type as patterns to reference (handy for modding), rather " +
        "than search_prototype's name-based search or lookup_prototype's single exact lookup, both of " +
        "which require already knowing a name.",
      inputSchema: {
        type: z.string().describe('data.raw prototype type, e.g. "procession", "planet", "space-connection"'),
      },
    },
    async ({ type }) => {
      const result = await listPrototypesOfType(type);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "lookup_api",
    {
      title: "Lookup API docs",
      description:
        "Look up a Factorio Lua API name across the official runtime-api.json and prototype-api.json " +
        "docs from lua-api.factorio.com: a LuaXxx runtime class, one of its own methods by bare name " +
        '(e.g. "draw_sprite" resolves directly, tagged with which class it belongs to — no need to ' +
        'already know it lives on LuaRendering), a runtime concept, an event (e.g. ' +
        '"on_space_platform_changed_state"), a defines.* group (e.g. "space_platform_state", or a ' +
        'nested one like "direction" under defines.riding), a prototype type like "RecipePrototype", ' +
        "or a prototype helper type. A name can appear in more than one section (or more than once " +
        'within the same section — several classes each have their own "destroy" method); all matches ' +
        "are returned, tagged with which doc/section each came from, disambiguating context where a " +
        "bare name alone isn't enough (owning class for a method, full dotted path for a nested " +
        "define), and the Factorio version those docs reflect. Exact-name lookup only — not fuzzy/" +
        "substring search across the whole API surface. A class match can run large (LuaSurface's " +
        'full docs are ~90 methods\' worth) — pass section: "attributes" or "methods" to get back just ' +
        "one; only applies to class matches, everything else is unaffected.",
      inputSchema: {
        name: z.string().describe('API name, e.g. "LuaEntity", "RecipePrototype", "ItemIDAndCount"'),
        section: z
          .enum(["attributes", "methods", "all"])
          .optional()
          .describe('For a class match, return just this part. Defaults to "all" (the full class doc).'),
      },
    },
    async ({ name, section }) => {
      const result = await lookupApi(name, { section });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "search_changelog",
    {
      title: "Search changelog",
      description:
        "Search the official Factorio changelog (every version ever released, fetched live from " +
        'Wube\'s own changelog.txt) for "when did X change" questions — gameplay, balance, or modding ' +
        '(pass category: "Modding" for API/prototype-focused changes). Case-insensitive substring ' +
        "match over entry text; combine with sinceVersion to only see changes from a given version " +
        "onward. Not vendored/pinned like the recipe data — always reflects the current changelog.",
      inputSchema: {
        query: z.string().describe('Substring to search for, e.g. "procession", "quality", "beacon"'),
        sinceVersion: z.string().optional().describe('Only entries from this version or newer, e.g. "2.0.0"'),
        category: z.string().optional().describe('Exact category match, e.g. "Modding", "Bugfixes", "Changes"'),
        limit: z.number().int().positive().optional().describe("Caps result count. Default 100"),
      },
    },
    async ({ query, sinceVersion, category, limit }) => ({
      content: [
        { type: "text", text: JSON.stringify(await searchChangelog(query, { sinceVersion, category, limit }), null, 2) },
      ],
    }),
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
        blueprintString: z.string().describe('Raw blueprint string, e.g. starting with "0eNq..."'),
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
        'Encodes a blueprint JSON object (with a top-level "blueprint" or "blueprint_book" key) ' +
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
        "the returned targetResult, or pass targetResultName to be explicit. Pass planetName to check " +
        "direct ingredients that are only sourceable as a raw resource/tile-pumped fluid (no recipe " +
        "producer at all) against that planet's actual resources — flagged informationally in " +
        "unavailableOnPlanet; this tool never substitutes a different producer itself (that's " +
        "calculate_production_chain's job).",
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
        planetName: z.string().optional().describe('Planet internal name, e.g. "vulcanus" — checks raw-resource ingredient availability, informational only'),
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
        'mining drills / fluid pumps for raw resources) to a target output rate — e.g. "1 Foundation/sec" ' +
        "resolved all the way down to raw ores and fluids, not just the direct ingredient list. Returns a " +
        "flat, root-first list of nodes; group by each node's `depth` for a tiered build order. A shared " +
        "ingredient needed by more than one branch (e.g. an intermediate used in two different products) " +
        "is a single aggregated node with its total rate summed across every branch, never duplicated per " +
        "branch. Every level auto-picks its own machine/drill/pump the same way calculate_ratio does with " +
        "no machine override, so this doesn't support per-level modules or beacons — use calculate_ratio " +
        "for tuning a specific recipe once you know which one matters. Recycling recipes are excluded " +
        "from ingredient resolution by default, to avoid the cyclic complexity they'd introduce — pass " +
        "allowRecycling to allow them strictly as a last resort, only for an ingredient with no other " +
        "producer at all (e.g. Fulgora's early economy, which is fundamentally scrap-recycling-driven); " +
        "never preferred over, or even listed alongside, a producer that already works. When an " +
        "ingredient has more than one non-recycling producer recipe, one is auto-picked (preferring the " +
        "one where it's the main product, not an incidental byproduct) and the rest are listed under " +
        '`alternateRecipes` — pass recipeSelections to force a specific one (this also works to force a ' +
        "recycling recipe even with allowRecycling left off). An ingredient can also be " +
        'sourced by spoilage (e.g. Gleba\'s iron-bacteria -> iron-ore): `kind: "spoilage"` nodes are a ' +
        "fixed-delay 1:1 conversion with no machine — `spoilTicks` is an informational buffer-time note, " +
        "not a throughput constraint like `machinesNeeded` on recipe/mining/pumping nodes. Spoilage " +
        "sources show up in `alternateRecipes` alongside recipes and can be forced the same way via " +
        'recipeSelections; see list_spoilage_chains for "what spoils into what". A node with `kind: ' +
        '"unresolved"` has no known recipe, resource, or spoilage producer in the data (e.g. Gleba\'s yumako, which ' +
        "is farmed rather than crafted or mined). Rare genuine cycles elsewhere in the data are broken " +
        "with a best-effort rate and flagged `approximate: true` rather than silently dropped. Pass " +
        "planetName to restrict mining/pumping producer selection to what actually autoplaces on that " +
        "planet (a resource or tile-pumped fluid existing in data.raw doesn't mean it's available there " +
        "— e.g. calcite doesn't autoplace on Gleba, Vulcanus's sulfuric-acid-geyser doesn't autoplace on " +
        'Fulgora); recipe/spoilage producers are unaffected. A leaf with no planet-viable producer at ' +
        'all comes back `kind: "unresolved"` with `unresolvedReason` explaining why, instead of silently ' +
        "defaulting to an off-planet resource.",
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
        planetName: z.string().optional().describe('Planet internal name, e.g. "vulcanus" — restricts mining/pumping to what actually autoplaces there'),
        allowRecycling: z
          .boolean()
          .optional()
          .describe(
            "Allow recycling recipes as a last-resort producer, only when nothing else produces the ingredient at all (e.g. Fulgora's scrap economy). Default false.",
          ),
      },
    },
    async (options) => ({
      content: [{ type: "text", text: JSON.stringify(await calculateProductionChain(options), null, 2) }],
    }),
  );

  server.registerTool(
    "list_recipes_consuming",
    {
      title: "List recipes consuming an ingredient",
      description:
        'Every recipe that consumes a given item or fluid as an ingredient — the "what\'s this used ' +
        'for" mirror of calculate_production_chain\'s internal producer lookup. Useful for finding ' +
        "alternate downstream uses for a byproduct, or candidate recipes to pass via " +
        "calculate_production_chain's recipeSelections when you know the ingredient but not the recipe " +
        'name (e.g. "what consumes molten-iron" before picking a Foundry casting recipe). Recycling ' +
        "recipes are excluded — same convention as the chain tool's producer index.",
      inputSchema: {
        type: z.string().describe('Ingredient type, e.g. "item" or "fluid"'),
        name: z.string().describe('Ingredient internal name, e.g. "molten-iron"'),
      },
    },
    async ({ type, name }) => ({
      content: [{ type: "text", text: JSON.stringify(await listRecipesConsuming(type, name), null, 2) }],
    }),
  );

  server.registerTool(
    "list_recipes_made_in",
    {
      title: "List recipes made in a machine",
      description:
        "Every recipe craftable in a given crafting machine (assembling machine, furnace, rocket " +
        "silo), resolved via its crafting_categories — e.g. every casting recipe a Foundry can run. " +
        "Throws if the named prototype isn't a crafting machine at all.",
      inputSchema: {
        machineType: z.string().describe('Machine prototype type, e.g. "assembling-machine" or "furnace"'),
        machineName: z.string().describe('Machine prototype internal name, e.g. "foundry"'),
      },
    },
    async ({ machineType, machineName }) => ({
      content: [{ type: "text", text: JSON.stringify(await listRecipesMadeIn(machineType, machineName), null, 2) }],
    }),
  );

  server.registerTool(
    "list_spoilage_chains",
    {
      title: "List spoilage chains",
      description:
        'Every item that spoils into another item — "what spoils into what" discovery, e.g. Gleba\'s ' +
        "iron-bacteria -> iron-ore (3600 ticks). This is the same data calculate_production_chain's " +
        '`kind: "spoilage"` producer nodes draw from; use it to find spoilage sources to force via ' +
        "recipeSelections when you know the target item but not what spoils into it. Items that spoil " +
        "away entirely rather than into another item (e.g. biter-egg) are excluded.",
      inputSchema: {},
    },
    async () => ({
      content: [{ type: "text", text: JSON.stringify(await listSpoilageChains(), null, 2) }],
    }),
  );

  server.registerTool(
    "list_planet_resources",
    {
      title: "List planet resources",
      description:
        "What's actually minable/pumpable on a given planet: resource-type prototypes that autoplace " +
        "there (ordinary ore/fluid patches), other autoplaced entities with a minable field (e.g. " +
        'Vulcanus\'s volcanic rocks or Gleba\'s stromatolites, which yield stone/ore but aren\'t data.raw ' +
        'type "resource" — never mining-drill-automatable, informational only, not modeled as a ' +
        "producer by calculate_production_chain), and fluids pumpable from that planet's tiles (e.g. " +
        "Vulcanus's lava, Nauvis's water). calculate_production_chain already accepts planetName " +
        "directly and restricts its own mining/pumping resolution to this same data internally — pass " +
        "it there rather than manually cross-referencing this tool's output into recipeSelections. Use " +
        "this tool instead when inspecting/comparing planets directly, or to build an explicit " +
        "recipeSelections override for a case where the default planet-aware auto-selection isn't the " +
        "producer you want.",
      inputSchema: {
        planetName: z.string().describe('Planet internal name, e.g. "vulcanus"'),
      },
    },
    async ({ planetName }) => ({
      content: [{ type: "text", text: JSON.stringify(await listPlanetResources(planetName), null, 2) }],
    }),
  );

  server.registerResource(
    "planets",
    "factorio://planets",
    {
      title: "Planet resources (all planets)",
      description:
        "Minable resources, other minable entities, and pumpable tile fluids for every planet in " +
        "data.raw at once — the same data list_planet_resources returns per-planet, precomputed for " +
        "cases that need to compare planets or check several at once without one call per planet.",
      mimeType: "application/json",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(await listAllPlanetResources(), null, 2) }],
    }),
  );

  server.registerPrompt(
    "plan_chain",
    {
      title: "Plan a planet-aware production chain",
      description:
        "Builds a full production chain for a recipe at a target rate, and — when a planet is given — " +
        "walks through making it actually valid on that planet: checking list_planet_resources against " +
        "calculate_production_chain's mining/pumping leaves and forcing recipeSelections away from " +
        "resources the planet doesn't have.",
      argsSchema: {
        recipeName: z.string().describe('Recipe internal name, e.g. "production-science-pack"'),
        targetRatePerSecond: z.string().describe('Desired output rate per second, e.g. "20"'),
        planetName: z.string().optional().describe('Planet internal name, e.g. "vulcanus" — omit for a planet-agnostic chain'),
      },
    },
    ({ recipeName, targetRatePerSecond, planetName }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: planetName
              ? `Build a full production chain for "${recipeName}" at ${targetRatePerSecond}/s, valid on ${planetName}.\n\n` +
                `1. Call calculate_production_chain for "${recipeName}" at ${targetRatePerSecond}/s with ` +
                `planetName: "${planetName}" — mining/pumping producer selection is already restricted to ` +
                `what actually autoplaces on ${planetName}, so no separate list_planet_resources ` +
                `cross-referencing step is needed.\n` +
                `2. For every node with kind "unresolved" and an unresolvedReason mentioning ${planetName}, ` +
                `that ingredient has no planet-viable producer at all. Use list_recipes_consuming and ` +
                `list_recipes_made_in to look for an alternate producer recipe; if you find one, re-run ` +
                `calculate_production_chain with recipeSelections forcing it. If none exists, this ` +
                `ingredient genuinely needs to be imported from another planet — call it out explicitly ` +
                `rather than leaving it silently unresolved.\n` +
                `3. Summarize the final per-node machine counts, and separately list anything that must be ` +
                `imported from another planet.`
              : `Build a full production chain for "${recipeName}" at ${targetRatePerSecond}/s using ` +
                `calculate_production_chain, and summarize the per-node machine counts grouped by depth.`,
          },
        },
      ],
    }),
  );

  return server;
}
