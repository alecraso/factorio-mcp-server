import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCraftingCategoryIndex, buildRecipeUnlockIndex } from "./indexes.js";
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
