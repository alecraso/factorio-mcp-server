import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeRecipe, type SummarizeRecipeDeps } from "./summary.js";
import type { DataRaw, DataRawResult, LocaleData } from "./types.js";

const SOURCE: DataRawResult["source"] = {
  kind: "live",
  factorioVersion: "2.1.12",
  mods: [],
  dumpedAt: "2026-08-05T00:00:00.000Z",
};

function depsFor(dataRaw: DataRaw, locale: LocaleData | null): SummarizeRecipeDeps {
  return {
    getDataRaw: async () => ({ dataRaw, source: SOURCE }),
    getLocaleData: locale
      ? async () => locale
      : async () => {
          throw new Error("no locale available");
        },
  };
}

// Mirrors the real Foundation recipe shape closely enough to exercise every
// branch of the cross-referencing logic without needing a real install.
const FOUNDATION_DATA_RAW: DataRaw = {
  recipe: {
    foundation: {
      categories: ["crafting-with-fluid"],
      ingredients: [{ type: "item", name: "stone", amount: 20 }],
      results: [{ type: "item", name: "foundation", amount: 1 }],
      energy_required: 30,
      enabled: false,
    },
    "foundation-recycling": {
      categories: ["recycling"],
      ingredients: [{ type: "item", name: "foundation", amount: 1 }],
      results: [{ type: "item", name: "stone", amount: 5 }],
    },
  },
  item: {
    foundation: {
      place_as_tile: { tile_condition: ["water", "lava"] },
    },
  },
  "assembling-machine": {
    "assembling-machine-3": { crafting_categories: ["crafting", "crafting-with-fluid"] },
    "assembling-machine-1": { crafting_categories: ["crafting"] },
  },
  technology: {
    foundation: { effects: [{ type: "unlock-recipe", recipe: "foundation" }] },
  },
};

// Real Factorio locale dumps group all entity-type prototypes (assembling
// machines, furnaces, etc.) under a single entity-locale.json — there's no
// per-prototype-type file — so building display names live under "entity",
// matching summarizeRecipe's real lookup priority.
const FOUNDATION_LOCALE: LocaleData = {
  item: {
    names: { foundation: "Foundation" },
    descriptions: { foundation: "Engineered structural foundation." },
  },
  entity: {
    names: { "assembling-machine-3": "Assembling machine 3" },
    descriptions: {},
  },
};

test("summarizeRecipe cross-references made-in, unlock, recycling, and placement in one call", async () => {
  const summary = await summarizeRecipe("foundation", depsFor(FOUNDATION_DATA_RAW, FOUNDATION_LOCALE));

  assert.equal(summary.displayName, "Foundation");
  assert.equal(summary.description, "Engineered structural foundation.");
  assert.equal(summary.craftingTimeSeconds, 30);
  assert.equal(summary.enabledByDefault, false);
  assert.deepEqual(summary.madeIn, [
    { type: "assembling-machine", name: "assembling-machine-3", displayName: "Assembling machine 3" },
  ]);
  assert.deepEqual(summary.unlockedBy, ["foundation"]);
  assert.equal(summary.recyclingRecipe, "foundation-recycling");
  assert.deepEqual(summary.canBePlacedOn, ["water", "lava"]);
});

test("summarizeRecipe throws a clear error for an unknown recipe", async () => {
  await assert.rejects(
    () => summarizeRecipe("not-a-real-recipe", depsFor(FOUNDATION_DATA_RAW, FOUNDATION_LOCALE)),
    /No recipe found named "not-a-real-recipe"/,
  );
});

test("summarizeRecipe defaults enabledByDefault to true when the field is absent", async () => {
  const dataRaw: DataRaw = {
    recipe: { "iron-gear-wheel": { ingredients: [], results: [] } },
  };
  const summary = await summarizeRecipe("iron-gear-wheel", depsFor(dataRaw, null));
  assert.equal(summary.enabledByDefault, true);
});

test("summarizeRecipe returns null recyclingRecipe/canBePlacedOn when neither exists", async () => {
  const dataRaw: DataRaw = {
    recipe: { "iron-gear-wheel": { ingredients: [], results: [{ type: "item", name: "iron-gear-wheel", amount: 1 }] } },
    item: { "iron-gear-wheel": {} },
  };
  const summary = await summarizeRecipe("iron-gear-wheel", depsFor(dataRaw, null));
  assert.equal(summary.recyclingRecipe, null);
  assert.equal(summary.canBePlacedOn, null);
});

test("summarizeRecipe degrades gracefully to null description/displayName when locale is unavailable", async () => {
  const summary = await summarizeRecipe("foundation", depsFor(FOUNDATION_DATA_RAW, null));
  assert.equal(summary.displayName, null);
  assert.equal(summary.description, null);
  // Everything derivable from data.raw alone should still be populated.
  assert.equal(summary.recyclingRecipe, "foundation-recycling");
});

test("summarizeRecipe falls back to singular `category` when `categories` is absent", async () => {
  const dataRaw: DataRaw = {
    recipe: { "basic-smelt": { category: "smelting", ingredients: [], results: [] } },
    furnace: { "stone-furnace": { crafting_categories: ["smelting"] } },
  };
  const summary = await summarizeRecipe("basic-smelt", depsFor(dataRaw, null));
  assert.deepEqual(summary.madeIn, [{ type: "furnace", name: "stone-furnace", displayName: null }]);
});
