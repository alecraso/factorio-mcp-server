import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCraftingCategoryIndex,
  buildRecipeUnlockIndex,
  buildIngredientConsumerIndex,
  buildRecipesByCategoryIndex,
  buildSpoilageProducerIndex,
} from "./indexes.js";
import type { DataRaw } from "./types.js";

test("buildCraftingCategoryIndex maps a category to every prototype declaring it, across types", () => {
  const dataRaw: DataRaw = {
    "assembling-machine": {
      "assembling-machine-3": { crafting_categories: ["crafting", "crafting-with-fluid"] },
    },
    furnace: {
      "electric-furnace": { crafting_categories: ["smelting"] },
    },
  };

  const index = buildCraftingCategoryIndex(dataRaw);

  assert.deepEqual(index.get("crafting-with-fluid"), [
    { type: "assembling-machine", name: "assembling-machine-3" },
  ]);
  assert.deepEqual(index.get("smelting"), [{ type: "furnace", name: "electric-furnace" }]);
  assert.equal(index.get("nonexistent-category"), undefined);
});

test("buildCraftingCategoryIndex ignores prototypes with no crafting_categories field", () => {
  const dataRaw: DataRaw = {
    item: { "iron-plate": { type: "item" } },
  };

  const index = buildCraftingCategoryIndex(dataRaw);

  assert.equal(index.size, 0);
});

test("buildRecipeUnlockIndex maps a recipe to the technologies that unlock it", () => {
  const dataRaw: DataRaw = {
    technology: {
      foundation: {
        effects: [{ type: "unlock-recipe", recipe: "foundation" }],
      },
      "unrelated-tech": {
        effects: [{ type: "unlock-recipe", recipe: "some-other-recipe" }],
      },
    },
  };

  const index = buildRecipeUnlockIndex(dataRaw);

  assert.deepEqual(index.get("foundation"), ["foundation"]);
  assert.deepEqual(index.get("some-other-recipe"), ["unrelated-tech"]);
  assert.equal(index.get("never-unlocked"), undefined);
});

test("buildIngredientConsumerIndex maps an ingredient to every recipe that consumes it", () => {
  const dataRaw: DataRaw = {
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
    },
  };

  const index = buildIngredientConsumerIndex(dataRaw);

  assert.deepEqual(index.get("fluid:molten-iron"), ["casting-iron", "casting-iron-stick"]);
  assert.deepEqual(index.get("fluid:molten-copper"), ["casting-copper"]);
  assert.equal(index.get("item:nothing-consumes-this"), undefined);
});

test("buildSpoilageProducerIndex maps a spoil_result to every item that spoils into it", () => {
  const dataRaw: DataRaw = {
    item: {
      "iron-bacteria": { spoil_ticks: 3600, spoil_result: "iron-ore" },
      "copper-bacteria": { spoil_ticks: 3600, spoil_result: "copper-ore" },
      nutrients: { spoil_ticks: 18000, spoil_result: "spoilage" },
      // No spoil_result — spoils away entirely via spoil_to_trigger_result instead.
      "biter-egg": { spoil_ticks: 108000 },
      // No spoilage fields at all.
      "iron-plate": { stack_size: 100 },
    },
  };

  const index = buildSpoilageProducerIndex(dataRaw);

  assert.deepEqual(index.get("item:iron-ore"), ["iron-bacteria"]);
  assert.deepEqual(index.get("item:copper-ore"), ["copper-bacteria"]);
  assert.deepEqual(index.get("item:spoilage"), ["nutrients"]);
  assert.equal(index.get("item:biter-egg"), undefined);
  assert.equal(index.size, 3);
});

test("buildIngredientConsumerIndex excludes recycling recipes", () => {
  const dataRaw: DataRaw = {
    recipe: {
      "foundation-recycling": {
        categories: ["recycling"],
        ingredients: [{ type: "item", name: "foundation", amount: 1 }],
        results: [{ type: "item", name: "stone", amount: 5 }],
      },
    },
  };

  const index = buildIngredientConsumerIndex(dataRaw);

  assert.equal(index.get("item:foundation"), undefined);
});

test("buildIngredientConsumerIndex skips recipes with a non-array ingredients field", () => {
  const dataRaw: DataRaw = {
    recipe: {
      "recipe-unknown": { categories: ["crafting"], ingredients: {}, results: [] },
    },
  };

  assert.doesNotThrow(() => buildIngredientConsumerIndex(dataRaw));
});

test("buildRecipesByCategoryIndex maps a category to every recipe declaring it, falling back to singular category", () => {
  const dataRaw: DataRaw = {
    recipe: {
      widget: { categories: ["crafting", "crafting-with-fluid"], ingredients: [], results: [] },
      gadget: { categories: ["crafting"], ingredients: [], results: [] },
      "basic-smelt": { category: "smelting", ingredients: [], results: [] },
      unspecified: { ingredients: [], results: [] },
    },
  };

  const index = buildRecipesByCategoryIndex(dataRaw);

  assert.deepEqual(index.get("crafting"), ["widget", "gadget", "unspecified"]);
  assert.deepEqual(index.get("crafting-with-fluid"), ["widget"]);
  assert.deepEqual(index.get("smelting"), ["basic-smelt"]);
});

test("buildRecipeUnlockIndex ignores non-unlock-recipe effects", () => {
  const dataRaw: DataRaw = {
    technology: {
      "speed-research": {
        effects: [{ type: "nothing" }, { type: "unlock-recipe" /* missing recipe field */ }],
      },
    },
  };

  const index = buildRecipeUnlockIndex(dataRaw);

  assert.equal(index.size, 0);
});
