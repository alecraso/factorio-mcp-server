import { test } from "node:test";
import assert from "node:assert/strict";
import { listRecipesConsuming, listRecipesMadeIn, listSpoilageChains, type RecipeQueryDeps } from "./recipe-queries.js";
import type { DataRaw, DataRawResult, LocaleData } from "./types.js";

const SOURCE: DataRawResult["source"] = {
  kind: "live",
  factorioVersion: "2.1.12",
  mods: [],
  dumpedAt: "2026-08-05T00:00:00.000Z",
};

const DATA_RAW: DataRaw = {
  recipe: {
    "casting-iron": {
      categories: ["crafting"],
      ingredients: [{ type: "fluid", name: "molten-iron", amount: 20 }],
      results: [{ type: "item", name: "iron-plate", amount: 2 }],
    },
    "casting-iron-stick": {
      categories: ["crafting"],
      ingredients: [{ type: "fluid", name: "molten-iron", amount: 20 }],
      results: [{ type: "item", name: "iron-stick", amount: 4 }],
    },
    "casting-copper": {
      categories: ["crafting"],
      ingredients: [{ type: "fluid", name: "molten-copper", amount: 20 }],
      results: [{ type: "item", name: "copper-plate", amount: 2 }],
    },
    "molten-iron-recycling": {
      categories: ["recycling"],
      ingredients: [{ type: "fluid", name: "molten-iron", amount: 5 }],
      results: [],
    },
  },
  "assembling-machine": {
    "assembling-machine-3": { crafting_categories: ["crafting"] },
  },
  furnace: {
    "electric-furnace": { crafting_categories: ["smelting"] },
  },
  item: {
    "iron-bacteria": { spoil_ticks: 3600, spoil_result: "iron-ore" },
    "copper-bacteria": { spoil_ticks: 3600, spoil_result: "copper-ore" },
    // Spoils away entirely via spoil_to_trigger_result instead — no spoil_result.
    "biter-egg": { spoil_ticks: 108000 },
    "iron-plate": { stack_size: 100 },
  },
};

const LOCALE: LocaleData = {
  recipe: {
    names: { "casting-iron": "Casting iron", "casting-iron-stick": "Casting iron stick" },
    descriptions: {},
  },
  item: {
    names: { "iron-bacteria": "Iron bacteria", "iron-ore": "Iron ore" },
    descriptions: {},
  },
};

function deps(dataRaw: DataRaw = DATA_RAW, locale: LocaleData | null = LOCALE): RecipeQueryDeps {
  return {
    getDataRaw: async () => ({ dataRaw, source: SOURCE }),
    getLocaleData: async () => locale,
  };
}

test("listRecipesConsuming returns every recipe consuming the given ingredient, with display names", async () => {
  const result = await listRecipesConsuming("fluid", "molten-iron", deps());
  assert.deepEqual(result.recipes, [
    { name: "casting-iron", displayName: "Casting iron" },
    { name: "casting-iron-stick", displayName: "Casting iron stick" },
  ]);
});

test("listRecipesConsuming excludes recycling recipes", async () => {
  const result = await listRecipesConsuming("fluid", "molten-iron", deps());
  assert.ok(!result.recipes.some((r) => r.name === "molten-iron-recycling"));
});

test("listRecipesConsuming returns an empty list for an ingredient nothing consumes", async () => {
  const result = await listRecipesConsuming("item", "nothing-uses-this", deps());
  assert.deepEqual(result.recipes, []);
});

test("listRecipesMadeIn returns every recipe craftable in the given machine via its crafting_categories", async () => {
  const result = await listRecipesMadeIn("assembling-machine", "assembling-machine-3", deps());
  assert.deepEqual(result.craftingCategories, ["crafting"]);
  assert.deepEqual(
    result.recipes.map((r) => r.name),
    ["casting-copper", "casting-iron", "casting-iron-stick"],
  );
});

test("listRecipesMadeIn returns an empty recipe list for a machine whose category nothing uses", async () => {
  const result = await listRecipesMadeIn("furnace", "electric-furnace", deps());
  assert.deepEqual(result.recipes, []);
});

test("listRecipesMadeIn throws for an unknown machine prototype", async () => {
  await assert.rejects(
    () => listRecipesMadeIn("assembling-machine", "not-a-real-machine", deps()),
    /No prototype found for type "assembling-machine", name "not-a-real-machine"/,
  );
});

test("listRecipesMadeIn throws for a prototype with no crafting_categories", async () => {
  const dataRaw: DataRaw = { item: { "iron-plate": {} } };
  await assert.rejects(
    () => listRecipesMadeIn("item", "iron-plate", deps(dataRaw, null)),
    /isn't a crafting machine/,
  );
});

test("listSpoilageChains returns every item that spoils into another item, with display names", async () => {
  const result = await listSpoilageChains(deps());
  assert.deepEqual(result.chains, [
    { itemName: "copper-bacteria", itemDisplayName: null, spoilTicks: 3600, spoilResult: "copper-ore", spoilResultDisplayName: null },
    { itemName: "iron-bacteria", itemDisplayName: "Iron bacteria", spoilTicks: 3600, spoilResult: "iron-ore", spoilResultDisplayName: "Iron ore" },
  ]);
});

test("listSpoilageChains excludes items that spoil away entirely (no spoil_result) and items that don't spoil at all", async () => {
  const result = await listSpoilageChains(deps());
  assert.ok(!result.chains.some((c) => c.itemName === "biter-egg"));
  assert.ok(!result.chains.some((c) => c.itemName === "iron-plate"));
});
