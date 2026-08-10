import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateProductionChain, type CalculateProductionChainDeps, type ChainNode } from "./chain.js";
import { listPlanetResources } from "./planets.js";
import type { DataRaw, DataRawResult } from "./types.js";

const SOURCE: DataRawResult["source"] = {
  kind: "live",
  factorioVersion: "2.1.12",
  mods: [],
  dumpedAt: "2026-08-05T00:00:00.000Z",
};

// widget <- gear (shared by two branches, aggregated) + plate (mined ore)
// gear <- plate + screw
// screw <- plate
// plate <- ore (mined, "ore-patch" resource named differently than its output)
// water <- tile-pumped (offshore-pump-equivalent)
// Also: a genuine two-recipe cycle (loopy-a <-> loopy-b) to exercise the
// cycle-breaking fallback, and a byproduct trap (decoy-recipe produces
// "trap" as a byproduct while also consuming it — the real producer is
// "trap-recipe", named the same as the ingredient) to exercise alternate
// selection avoiding an artificial cycle.
const DATA_RAW: DataRaw = {
  recipe: {
    widget: {
      categories: ["crafting"],
      ingredients: [
        { type: "item", name: "gear", amount: 2 },
        { type: "item", name: "plate", amount: 1 },
      ],
      results: [{ type: "item", name: "widget", amount: 1 }],
      energy_required: 1,
    },
    gear: {
      categories: ["crafting"],
      ingredients: [
        { type: "item", name: "plate", amount: 1 },
        { type: "item", name: "screw", amount: 2 },
      ],
      results: [{ type: "item", name: "gear", amount: 1 }],
      energy_required: 1,
    },
    screw: {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "plate", amount: 1 }],
      results: [{ type: "item", name: "screw", amount: 4 }],
      energy_required: 1,
    },
    plate: {
      categories: ["smelting"],
      ingredients: [{ type: "item", name: "ore", amount: 1 }],
      results: [{ type: "item", name: "plate", amount: 1 }],
      energy_required: 1,
    },
    // Byproduct trap: "decoy-recipe" produces "trap" as a byproduct while
    // consuming "trap" itself as an ingredient — a real producer
    // ("trap-recipe", named the same as the target) also exists and should
    // be preferred, avoiding the artificial cycle decoy-recipe would cause.
    "trap-recipe": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "plate", amount: 1 }],
      results: [{ type: "item", name: "trap", amount: 1 }],
      energy_required: 1,
    },
    "decoy-recipe": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "trap", amount: 1 }],
      results: [
        { type: "item", name: "gadget", amount: 1 },
        { type: "item", name: "trap", amount: 1 },
      ],
      main_product: "gadget",
      energy_required: 1,
    },
    // A genuine two-recipe cycle strictly between loop-a and loop-b, entered
    // via a single edge from loop-entry (root) — mirroring the real
    // fluoroketone-hot/cold deadlock shape: loop-a has two parents
    // (loop-entry and loopy-b), loop-b has only one (loopy-a), so loop-a's
    // in-degree never reaches 0 without loopy-b processing first, which
    // itself needs loop-a first. No name-based or main_product signal
    // exists to avoid this — it's a true structural cycle.
    "loop-entry": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "loop-a", amount: 1 }],
      results: [{ type: "item", name: "loop-entry", amount: 1 }],
      energy_required: 1,
    },
    "loopy-a": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "loop-b", amount: 1 }],
      results: [{ type: "item", name: "loop-a", amount: 1 }],
      energy_required: 1,
    },
    "loopy-b": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "loop-a", amount: 1 }],
      results: [{ type: "item", name: "loop-b", amount: 1 }],
      energy_required: 1,
    },
    // For allowRecycling tests, mirroring real scrap-recycling: gizmo has
    // NO normal recipe producer, only this recycling one — a genuine
    // Fulgora-scrap-economy shape. screw is included as a second possible
    // result specifically to test the non-goal (screw already has its own
    // real recipe producer above, so recycling must never be preferred for
    // it even with allowRecycling on).
    "gizmo-user": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "gizmo", amount: 1 }],
      results: [{ type: "item", name: "gizmo-user", amount: 1 }],
      energy_required: 1,
    },
    "scrap-recycling": {
      categories: ["recycling"],
      ingredients: [{ type: "item", name: "scrap", amount: 1 }],
      results: [
        { type: "item", name: "gizmo", amount: 1, shared_probability: { min: 0, max: 0.25 } },
        { type: "item", name: "screw", amount: 1, shared_probability: { min: 0.25, max: 0.5 } },
      ],
      energy_required: 0.2,
    },
    // For the self-referencing-recycling-recipe filter tests: mirrors
    // Factorio's real auto-generated per-item "X-recycling" recipe shape
    // (ingredient X -> a reduced-probability chance of result X, e.g. the
    // real holmium-ore-recycling) — structurally useless as X's own
    // producer, must never be picked even though it'd otherwise score as a
    // clean single-result match.
    "sprocket-user": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "sprocket", amount: 1 }],
      results: [{ type: "item", name: "sprocket-user", amount: 1 }],
      energy_required: 1,
    },
    "sprocket-recycling": {
      categories: ["recycling"],
      ingredients: [{ type: "item", name: "sprocket", amount: 1 }],
      results: [{ type: "item", name: "sprocket", amount: 1, shared_probability: { min: 0, max: 0.25 } }],
      energy_required: 0.03125,
    },
    // The only genuine (non-self-referencing) producer for sprocket.
    "junk-recycling": {
      categories: ["recycling"],
      ingredients: [{ type: "item", name: "junk", amount: 1 }],
      results: [{ type: "item", name: "sprocket", amount: 1, shared_probability: { min: 0, max: 0.5 } }],
      energy_required: 0.2,
    },
    // cog has ONLY a self-referencing recycling recipe — no genuine
    // producer at all, even with allowRecycling on.
    "cog-user": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "cog", amount: 1 }],
      results: [{ type: "item", name: "cog-user", amount: 1 }],
      energy_required: 1,
    },
    "cog-recycling": {
      categories: ["recycling"],
      ingredients: [{ type: "item", name: "cog", amount: 1 }],
      results: [{ type: "item", name: "cog", amount: 1, shared_probability: { min: 0, max: 0.25 } }],
      energy_required: 0.03125,
    },
    // For the barrel-logistics-exclusion tests (#55): mirrors the real
    // crude-oil-barrel (fill) / empty-crude-oil-barrel (empty) shape —
    // filling needs the very fluid emptying claims to produce, a genuine
    // circular dependency rather than a real source, distinct from the
    // recycling self-reference case (which loops back in one recipe, not two).
    "goop-user": {
      categories: ["crafting"],
      ingredients: [{ type: "fluid", name: "goop", amount: 1 }],
      results: [{ type: "item", name: "goop-user", amount: 1 }],
      energy_required: 1,
    },
    "fill-goop-barrel": {
      categories: ["crafting"],
      subgroup: "fill-barrel",
      ingredients: [
        { type: "fluid", name: "goop", amount: 50 },
        { type: "item", name: "barrel", amount: 1 },
      ],
      results: [{ type: "item", name: "goop-barrel", amount: 1 }],
      energy_required: 1,
    },
    "empty-goop-barrel": {
      categories: ["crafting"],
      subgroup: "empty-barrel",
      ingredients: [{ type: "item", name: "goop-barrel", amount: 1 }],
      results: [
        { type: "fluid", name: "goop", amount: 50 },
        { type: "item", name: "barrel", amount: 1 },
      ],
      energy_required: 1,
    },
    // A genuine (non-barrel) alternate producer, to confirm filtering picks
    // it over the barrel recipe rather than just falling to "unresolved".
    "sludge-user": {
      categories: ["crafting"],
      ingredients: [{ type: "fluid", name: "sludge", amount: 1 }],
      results: [{ type: "item", name: "sludge-user", amount: 1 }],
      energy_required: 1,
    },
    "sludge-synthesis": {
      categories: ["crafting"],
      ingredients: [{ type: "item", name: "plate", amount: 1 }],
      results: [{ type: "fluid", name: "sludge", amount: 1 }],
      energy_required: 1,
    },
    "fill-sludge-barrel": {
      categories: ["crafting"],
      subgroup: "fill-barrel",
      ingredients: [
        { type: "fluid", name: "sludge", amount: 50 },
        { type: "item", name: "barrel", amount: 1 },
      ],
      results: [{ type: "item", name: "sludge-barrel", amount: 1 }],
      energy_required: 1,
    },
    "empty-sludge-barrel": {
      categories: ["crafting"],
      subgroup: "empty-barrel",
      ingredients: [{ type: "item", name: "sludge-barrel", amount: 1 }],
      results: [
        { type: "fluid", name: "sludge", amount: 50 },
        { type: "item", name: "barrel", amount: 1 },
      ],
      energy_required: 1,
    },
  },
  "assembling-machine": {
    "assembler-1": { crafting_speed: 1, crafting_categories: ["crafting"], module_slots: 0, allowed_effects: [] },
  },
  furnace: {
    "furnace-1": { crafting_speed: 1, crafting_categories: ["smelting"], module_slots: 0, allowed_effects: [] },
  },
  recycler: {
    "recycler-1": { crafting_speed: 1, crafting_categories: ["recycling"], module_slots: 0, allowed_effects: [] },
  },
  resource: {
    // Resource prototype deliberately named differently than its output,
    // mirroring the real fluorine-vent -> "fluorine" mismatch.
    "ore-patch": {
      category: "basic-solid",
      minable: { mining_time: 2, result: "ore" },
    },
    "scrap-patch": {
      category: "basic-solid",
      minable: { mining_time: 1, result: "scrap" },
    },
  },
  "mining-drill": {
    drill: { resource_categories: ["basic-solid"], mining_speed: 1 },
  },
  tile: {
    "water-tile": { fluid: "water" },
  },
  "offshore-pump": {
    pump: { pumping_speed: 5 },
  },
  item: {
    // Spoils 1:1 into "ore" — mirrors iron-bacteria -> iron-ore, but "ore" is
    // also mined via ore-patch above, so mining should still win by default.
    "ore-bacteria": { spoil_ticks: 3600, spoil_result: "ore" },
  },
  // Two planets for planetName-gating tests: one where ore-patch/water-tile
  // actually autoplace, one where neither does (mirrors real Gleba having
  // no calcite, Fulgora having no sulfuric-acid-geyser).
  planet: {
    "ore-planet": {
      map_gen_settings: {
        autoplace_settings: {
          entity: { settings: { "ore-patch": {} } },
          tile: { settings: { "water-tile": {} } },
        },
      },
    },
    "bare-planet": {
      map_gen_settings: {
        autoplace_settings: {
          entity: { settings: {} },
          tile: { settings: {} },
        },
      },
    },
  },
};

function deps(dataRaw: DataRaw = DATA_RAW): CalculateProductionChainDeps {
  const getDataRaw = async () => ({ dataRaw, source: SOURCE });
  const getLocaleData = async () => null;
  return {
    getDataRaw,
    getLocaleData,
    // Wired to the real listPlanetResources against this same mocked
    // dataRaw, rather than a separate hand-rolled fake — keeps these tests
    // honest about what the real planet-resolution logic actually reports.
    listPlanetResources: (planetName: string) => listPlanetResources(planetName, { getDataRaw, getLocaleData }),
  };
}

function byKey(nodes: ChainNode[], key: string) {
  const node = nodes.find((n) => n.key === key);
  assert.ok(node, `expected a node for ${key}`);
  return node!;
}

test("expands a recipe down through its ingredients' own producing recipes", async () => {
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1 }, deps());
  const keys = result.nodes.map((n) => n.key);
  assert.deepEqual(keys.sort(), ["item:gear", "item:ore", "item:plate", "item:screw", "item:widget"].sort());
});

test("aggregates demand for an ingredient shared across branches into a single total, not per-branch", async () => {
  // plate is needed directly by widget (1/craft) and indirectly via gear (1/craft) and screw (1/craft per 4 screws).
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1 }, deps());
  const plate = byKey(result.nodes, "item:plate");
  // widget: 1 widget/s needs 2 gear/s + 1 plate/s.
  // gear: 2 gear/s needs 2 plate/s + 4 screw/s.
  // screw: 4 screw/s needs 1 plate/s (4 screws per craft, 1 plate per craft).
  // total plate demand = 1 (widget) + 2 (gear) + 1 (screw) = 4/s, a single aggregated node — not three separate ones.
  assert.ok(Math.abs(plate.ratePerSecond - 4) < 1e-9);
  assert.equal(result.nodes.filter((n) => n.key === "item:plate").length, 1);
});

test("resolves raw ore via a mining-drill leaf even when the resource prototype is named differently than its output", async () => {
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1 }, deps());
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "mining");
  assert.equal(ore.machine?.name, "drill");
});

test("prefers a recipe where the target is main_product/first-result over one where it's a mere byproduct, avoiding an artificial cycle", async () => {
  const result = await calculateProductionChain({ recipeName: "trap-recipe", targetRatePerSecond: 1 }, deps());
  // If this ever picked "decoy-recipe" as trap's producer it would create trap -> decoy-recipe -> trap, a cycle.
  assert.equal(result.nodes.length, 3); // item:trap (root) + item:plate + item:ore
  const trap = byKey(result.nodes, "item:trap");
  assert.equal(trap.kind, "recipe");
  assert.equal(trap.recipeName, "trap-recipe");
});

test("breaks a genuine cycle rather than dropping the nodes gated behind it, flagging the break as approximate", async () => {
  const result = await calculateProductionChain({ recipeName: "loop-entry", targetRatePerSecond: 1 }, deps());
  const keys = result.nodes.map((n) => n.key).sort();
  assert.deepEqual(keys, ["item:loop-a", "item:loop-b", "item:loop-entry"]);
  assert.equal(result.nodes.some((n) => n.approximate), true);
});

test("resolves a tile-pumped fluid (no resource prototype) via the highest-pumping_speed pump candidate", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "water-user": {
        categories: ["crafting"],
        ingredients: [{ type: "fluid", name: "water", amount: 10 }],
        results: [{ type: "item", name: "water-user", amount: 1 }],
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain({ recipeName: "water-user", targetRatePerSecond: 1 }, deps(dataRaw));
  const water = byKey(result.nodes, "fluid:water");
  assert.equal(water.kind, "pumping");
  assert.equal(water.machine?.name, "pump");
  assert.equal(water.outputPerCycle, 5);
});

test("prefers tile-pumping over a recipe that produces the same fluid as a byproduct (#46)", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "water-user": {
        categories: ["crafting"],
        ingredients: [{ type: "fluid", name: "water", amount: 10 }],
        results: [{ type: "item", name: "water-user", amount: 1 }],
        energy_required: 1,
      },
      // Mirrors empty-water-barrel: water is only an incidental byproduct here.
      "empty-water-barrel-equivalent": {
        categories: ["crafting-with-fluid"],
        ingredients: [{ type: "item", name: "filled-barrel", amount: 1 }],
        results: [
          { type: "fluid", name: "water", amount: 100 },
          { type: "item", name: "empty-barrel", amount: 1 },
        ],
        main_product: "empty-barrel",
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain({ recipeName: "water-user", targetRatePerSecond: 1 }, deps(dataRaw));
  const water = byKey(result.nodes, "fluid:water");
  assert.equal(water.kind, "pumping");
  // The recipe producer is still surfaced as a forceable alternate, not dropped entirely.
  assert.deepEqual(water.alternateRecipes, ["empty-water-barrel-equivalent"]);
});

test("prefers tile-pumping even over a genuine single-result recipe for the same fluid (#46)", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "water-user": {
        categories: ["crafting"],
        ingredients: [{ type: "fluid", name: "water", amount: 10 }],
        results: [{ type: "item", name: "water-user", amount: 1 }],
        energy_required: 1,
      },
      // Mirrors ice-melting: water is the recipe's only, genuine result — not
      // an incidental byproduct — but the free tile source should still win.
      "ice-melting-equivalent": {
        categories: ["crafting"],
        ingredients: [{ type: "item", name: "ice", amount: 1 }],
        results: [{ type: "fluid", name: "water", amount: 10 }],
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain({ recipeName: "water-user", targetRatePerSecond: 1 }, deps(dataRaw));
  const water = byKey(result.nodes, "fluid:water");
  assert.equal(water.kind, "pumping");
  assert.deepEqual(water.alternateRecipes, ["ice-melting-equivalent"]);
});

test("still resolves via recipe when a fluid has a producing recipe but no tile source exists (#46 non-goal)", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "goo-fluid-user": {
        categories: ["crafting"],
        ingredients: [{ type: "fluid", name: "goo-fluid", amount: 1 }],
        results: [{ type: "item", name: "goo-fluid-user", amount: 1 }],
        energy_required: 1,
      },
      "goo-fluid-recipe": {
        categories: ["crafting"],
        ingredients: [{ type: "item", name: "plate", amount: 1 }],
        results: [{ type: "fluid", name: "goo-fluid", amount: 1 }],
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain({ recipeName: "goo-fluid-user", targetRatePerSecond: 1 }, deps(dataRaw));
  const goo = byKey(result.nodes, "fluid:goo-fluid");
  assert.equal(goo.kind, "recipe");
  assert.equal(goo.recipeName, "goo-fluid-recipe");
});

test("planetName given, tile-pump beats an on-planet recipe byproduct too", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "water-user": {
        categories: ["crafting"],
        ingredients: [{ type: "fluid", name: "water", amount: 10 }],
        results: [{ type: "item", name: "water-user", amount: 1 }],
        energy_required: 1,
      },
      "empty-water-barrel-equivalent": {
        categories: ["crafting-with-fluid"],
        ingredients: [{ type: "item", name: "filled-barrel", amount: 1 }],
        results: [
          { type: "fluid", name: "water", amount: 100 },
          { type: "item", name: "empty-barrel", amount: 1 },
        ],
        main_product: "empty-barrel",
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain(
    { recipeName: "water-user", targetRatePerSecond: 1, planetName: "ore-planet" },
    deps(dataRaw),
  );
  const water = byKey(result.nodes, "fluid:water");
  assert.equal(water.kind, "pumping");
});

test("respects an explicit recipeSelections override even when a mining/pumping option would otherwise win by default", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "ore-from-recipe": {
        categories: ["crafting"],
        ingredients: [{ type: "item", name: "plate", amount: 1 }],
        results: [{ type: "item", name: "ore", amount: 2 }],
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain(
    { recipeName: "widget", targetRatePerSecond: 1, recipeSelections: { "item:ore": "ore-from-recipe" } },
    deps(dataRaw),
  );
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "recipe");
  assert.equal(ore.recipeName, "ore-from-recipe");
});

test("prefers mining over a spoilage source by default, but still lists the spoilage source as an alternate", async () => {
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1 }, deps());
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "mining");
  assert.deepEqual(ore.alternateRecipes, ["ore-bacteria"]);
});

test("resolves an ingredient with no recipe or resource producer via spoilage, 1:1 with the spoiling item's own rate", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "goo-user": {
        categories: ["crafting"],
        ingredients: [{ type: "item", name: "goo", amount: 3 }],
        results: [{ type: "item", name: "goo-user", amount: 1 }],
        energy_required: 1,
      },
    },
    item: {
      ...DATA_RAW.item,
      "goo-bacteria": { spoil_ticks: 7200, spoil_result: "goo" },
    },
  };
  const result = await calculateProductionChain({ recipeName: "goo-user", targetRatePerSecond: 2 }, deps(dataRaw));
  const goo = byKey(result.nodes, "item:goo");
  assert.equal(goo.kind, "spoilage");
  assert.equal(goo.recipeName, "goo-bacteria");
  assert.equal(goo.spoilTicks, 7200);
  // Output rate equals input rate for spoilage — no machinesNeeded concept.
  assert.equal(goo.machinesNeeded, undefined);
  assert.equal(goo.machinesNeededExact, undefined);
  assert.ok(Math.abs(goo.ratePerSecond - 6) < 1e-9); // 2 goo-user/s * 3 goo/craft

  const gooBacteria = byKey(result.nodes, "item:goo-bacteria");
  assert.ok(Math.abs(gooBacteria.ratePerSecond - 6) < 1e-9); // 1:1 conversion
  assert.equal(gooBacteria.kind, "unresolved"); // goo-bacteria itself has no known producer
});

test("respects a recipeSelections override naming a spoilage source even when mining would otherwise win by default", async () => {
  const result = await calculateProductionChain(
    { recipeName: "widget", targetRatePerSecond: 1, recipeSelections: { "item:ore": "ore-bacteria" } },
    deps(),
  );
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "spoilage");
  assert.equal(ore.recipeName, "ore-bacteria");
  assert.equal(ore.spoilTicks, 3600);
});

test("throws when recipeSelections names a recipe that doesn't actually produce the ingredient", async () => {
  await assert.rejects(
    () =>
      calculateProductionChain(
        { recipeName: "widget", targetRatePerSecond: 1, recipeSelections: { "item:ore": "gear" } },
        deps(),
      ),
    /doesn't produce item:ore/,
  );
});

test("flags an ingredient with no recipe or resource producer as unresolved rather than throwing", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "mystery-user": {
        categories: ["crafting"],
        ingredients: [{ type: "item", name: "mystery", amount: 1 }],
        results: [{ type: "item", name: "mystery-user", amount: 1 }],
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain({ recipeName: "mystery-user", targetRatePerSecond: 1 }, deps(dataRaw));
  const mystery = byKey(result.nodes, "item:mystery");
  assert.equal(mystery.kind, "unresolved");
  assert.equal(mystery.machine, undefined);
});

test("stops expanding beyond maxDepth, flagging the cutoff node rather than recursing forever", async () => {
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1, maxDepth: 1 }, deps());
  // depth 1 = gear/plate; ore (depth 2) should be cut off.
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "depth-limit");
});

test("reports byproducts informationally without crediting them back against demand elsewhere", async () => {
  const result = await calculateProductionChain({ recipeName: "decoy-recipe", targetRatePerSecond: 1 }, deps());
  const decoy = byKey(result.nodes, "item:gadget");
  assert.equal(decoy.byproducts?.[0]?.name, "trap");
  assert.ok(Math.abs((decoy.byproducts?.[0]?.ratePerSecond ?? 0) - 1) < 1e-9);
  // trap's own demand (as an ingredient of decoy-recipe itself) should NOT be reduced by its own byproduct credit.
  const trap = byKey(result.nodes, "item:trap");
  assert.ok(Math.abs(trap.ratePerSecond - 1) < 1e-9);
});

test("throws a clear error for an unknown root recipe", async () => {
  await assert.rejects(
    () => calculateProductionChain({ recipeName: "not-a-real-recipe", targetRatePerSecond: 1 }, deps()),
    /No recipe found named "not-a-real-recipe"/,
  );
});

test("planetName omitted: mining resolves exactly as before (no behavior change)", async () => {
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1 }, deps());
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "mining");
});

test("planetName given, resource autoplays there: mining still resolves normally", async () => {
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1, planetName: "ore-planet" }, deps());
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "mining");
});

test("planetName given, resource doesn't autoplay there: falls through to a recipe producer instead of mining off-planet", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "ore-from-recipe": {
        categories: ["crafting"],
        ingredients: [{ type: "item", name: "plate", amount: 1 }],
        results: [{ type: "item", name: "ore", amount: 2 }],
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1, planetName: "bare-planet" }, deps(dataRaw));
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "recipe");
  assert.equal(ore.recipeName, "ore-from-recipe");
});

test("planetName given, resource doesn't autoplay there and no other producer exists: flags unresolved with a reason, not silent off-planet mining", async () => {
  // Deliberately excludes ore-bacteria (spoilage isn't planet-filtered, so
  // it would otherwise correctly fill in as a valid fallback producer here
  // — this test is specifically about the "truly no producer at all" case).
  const dataRaw: DataRaw = { ...DATA_RAW, item: {} };
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1, planetName: "bare-planet" }, deps(dataRaw));
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "unresolved");
  assert.match(ore.unresolvedReason ?? "", /ore-patch/);
  assert.match(ore.unresolvedReason ?? "", /bare-planet/);
});

test("planetName given, tile-pumped fluid doesn't autoplay there and no recipe producer exists: flags unresolved with a reason", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "water-user": {
        categories: ["crafting"],
        ingredients: [{ type: "fluid", name: "water", amount: 10 }],
        results: [{ type: "item", name: "water-user", amount: 1 }],
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain(
    { recipeName: "water-user", targetRatePerSecond: 1, planetName: "bare-planet" },
    deps(dataRaw),
  );
  const water = byKey(result.nodes, "fluid:water");
  assert.equal(water.kind, "unresolved");
  assert.match(water.unresolvedReason ?? "", /water-tile/);
  assert.match(water.unresolvedReason ?? "", /bare-planet/);
});

test("planetName given, tile-pumped fluid does autoplay there: pumping still resolves normally", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "water-user": {
        categories: ["crafting"],
        ingredients: [{ type: "fluid", name: "water", amount: 10 }],
        results: [{ type: "item", name: "water-user", amount: 1 }],
        energy_required: 1,
      },
    },
  };
  const result = await calculateProductionChain(
    { recipeName: "water-user", targetRatePerSecond: 1, planetName: "ore-planet" },
    deps(dataRaw),
  );
  const water = byKey(result.nodes, "fluid:water");
  assert.equal(water.kind, "pumping");
});

test("planetName given, recipeSelections still wins outright over planet filtering", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "ore-from-recipe": {
        categories: ["crafting"],
        ingredients: [{ type: "item", name: "plate", amount: 1 }],
        results: [{ type: "item", name: "ore", amount: 2 }],
        energy_required: 1,
      },
    },
  };
  // ore-planet DOES have ore-patch, but force the recipe producer anyway.
  const result = await calculateProductionChain(
    { recipeName: "widget", targetRatePerSecond: 1, planetName: "ore-planet", recipeSelections: { "item:ore": "ore-from-recipe" } },
    deps(dataRaw),
  );
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "recipe");
  assert.equal(ore.recipeName, "ore-from-recipe");
});

test("planetName given, only recipe producer requires zero gravity (space-platform-only): falls through to spoilage instead of an unbuildable recipe (#54)", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "ore-from-crusher": {
        categories: ["crushing"],
        ingredients: [{ type: "item", name: "plate", amount: 1 }],
        results: [{ type: "item", name: "ore", amount: 2 }],
        energy_required: 1,
      },
    },
    "assembling-machine": {
      ...DATA_RAW["assembling-machine"],
      crusher: { crafting_speed: 1, crafting_categories: ["crushing"], surface_conditions: [{ property: "gravity", min: 0, max: 0 }] },
    },
  };
  const result = await calculateProductionChain({ recipeName: "widget", targetRatePerSecond: 1, planetName: "bare-planet" }, deps(dataRaw));
  const ore = byKey(result.nodes, "item:ore");
  assert.equal(ore.kind, "spoilage");
  assert.equal(ore.recipeName, "ore-bacteria");
  // Still surfaced informationally, just not chosen — a space platform could use it.
  assert.ok(ore.alternateRecipes?.includes("ore-from-crusher"));
});

test("planetName given, every recipe producer is space-platform-only and no other producer exists: flags unresolved with a reason", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: {
      ...DATA_RAW.recipe,
      "moonrock-user": {
        categories: ["crafting"],
        ingredients: [{ type: "item", name: "moonrock", amount: 1 }],
        results: [{ type: "item", name: "moonrock-user", amount: 1 }],
        energy_required: 1,
      },
      "moonrock-crushing": {
        categories: ["crushing"],
        ingredients: [{ type: "item", name: "plate", amount: 1 }],
        results: [{ type: "item", name: "moonrock", amount: 1 }],
        energy_required: 1,
      },
    },
    "assembling-machine": {
      ...DATA_RAW["assembling-machine"],
      crusher: { crafting_speed: 1, crafting_categories: ["crushing"], surface_conditions: [{ property: "gravity", min: 0, max: 0 }] },
    },
  };
  const result = await calculateProductionChain(
    { recipeName: "moonrock-user", targetRatePerSecond: 1, planetName: "bare-planet" },
    deps(dataRaw),
  );
  const moonrock = byKey(result.nodes, "item:moonrock");
  assert.equal(moonrock.kind, "unresolved");
  assert.match(moonrock.unresolvedReason ?? "", /space-platform-only/);
  assert.match(moonrock.unresolvedReason ?? "", /bare-planet/);
});

test("allowRecycling omitted (default false): a recycling-only ingredient stays unresolved", async () => {
  const result = await calculateProductionChain({ recipeName: "gizmo-user", targetRatePerSecond: 1 }, deps());
  const gizmo = byKey(result.nodes, "item:gizmo");
  assert.equal(gizmo.kind, "unresolved");
});

test("allowRecycling true: a recycling-only ingredient resolves via the recycling recipe, respecting shared_probability yield", async () => {
  const result = await calculateProductionChain(
    { recipeName: "gizmo-user", targetRatePerSecond: 1, allowRecycling: true },
    deps(),
  );
  const gizmo = byKey(result.nodes, "item:gizmo");
  assert.equal(gizmo.kind, "recipe");
  assert.equal(gizmo.recipeName, "scrap-recycling");
  // shared_probability { min: 0, max: 0.25 } -> 0.25 gizmo per craft, not 1.
  assert.ok(Math.abs((gizmo.outputPerCycle ?? 0) - 0.25) < 1e-9);
  // 1 gizmo/s at 0.25/craft needs 4 cycles/s -> cycleTime 0.2s (energy_required)/1 speed -> machinesNeededExact = 4 * 0.2 = 0.8.
  assert.ok(Math.abs((gizmo.machinesNeededExact ?? 0) - 0.8) < 1e-9);
  // Single recycling producer for gizmo -> no alternates to list.
  assert.equal(gizmo.alternateRecipes, undefined);
});

test("allowRecycling true: recycling is never preferred over an ingredient's existing real recipe producer", async () => {
  // screw is also one of scrap-recycling's possible results, but it already
  // has a real producer (the "screw" recipe) — recycling must not win, and
  // must not even be surfaced as an alternate (#47 non-goal).
  const result = await calculateProductionChain(
    { recipeName: "widget", targetRatePerSecond: 1, allowRecycling: true },
    deps(),
  );
  const screw = byKey(result.nodes, "item:screw");
  assert.equal(screw.kind, "recipe");
  assert.equal(screw.recipeName, "screw");
  assert.equal(screw.alternateRecipes, undefined);
});

test("recipeSelections forces a recycling recipe even with allowRecycling left false (default)", async () => {
  const result = await calculateProductionChain(
    { recipeName: "gizmo-user", targetRatePerSecond: 1, recipeSelections: { "item:gizmo": "scrap-recycling" } },
    deps(),
  );
  const gizmo = byKey(result.nodes, "item:gizmo");
  assert.equal(gizmo.kind, "recipe");
  assert.equal(gizmo.recipeName, "scrap-recycling");
});

test("allowRecycling true: never picks a self-referencing recycling recipe when a genuine alternate exists", async () => {
  const result = await calculateProductionChain(
    { recipeName: "sprocket-user", targetRatePerSecond: 1, allowRecycling: true },
    deps(),
  );
  const sprocket = byKey(result.nodes, "item:sprocket");
  assert.equal(sprocket.kind, "recipe");
  assert.equal(sprocket.recipeName, "junk-recycling");
  assert.equal(sprocket.alternateRecipes, undefined); // sprocket-recycling filtered out entirely, not just deprioritized
});

test("allowRecycling true: stays unresolved when the only recycling candidate is self-referencing", async () => {
  const result = await calculateProductionChain(
    { recipeName: "cog-user", targetRatePerSecond: 1, allowRecycling: true },
    deps(),
  );
  const cog = byKey(result.nodes, "item:cog");
  assert.equal(cog.kind, "unresolved");
});

test("recipeSelections can still force a self-referencing recycling recipe explicitly (override always trusted)", async () => {
  const result = await calculateProductionChain(
    { recipeName: "cog-user", targetRatePerSecond: 1, recipeSelections: { "item:cog": "cog-recycling" } },
    deps(),
  );
  const cog = byKey(result.nodes, "item:cog");
  assert.equal(cog.kind, "recipe");
  assert.equal(cog.recipeName, "cog-recycling");
});

test("a barrel-fill/empty recipe is never picked when a genuine recipe producer also exists (#55)", async () => {
  const result = await calculateProductionChain({ recipeName: "sludge-user", targetRatePerSecond: 1 }, deps());
  const sludge = byKey(result.nodes, "fluid:sludge");
  assert.equal(sludge.kind, "recipe");
  assert.equal(sludge.recipeName, "sludge-synthesis");
  // Excluded from alternateRecipes entirely too, same precedent as a
  // self-referencing recycling recipe — recipeSelections can still force it.
  assert.ok(!sludge.alternateRecipes?.includes("empty-sludge-barrel"));
});

test("barrel-fill/empty is the only candidate and nothing else resolves: flags unresolved with a reason, not a circular producer (#55)", async () => {
  const result = await calculateProductionChain({ recipeName: "goop-user", targetRatePerSecond: 1 }, deps());
  const goop = byKey(result.nodes, "fluid:goop");
  assert.equal(goop.kind, "unresolved");
  assert.match(goop.unresolvedReason ?? "", /barrel-fill\/empty logistics/);
  // Only empty-goop-barrel actually produces fluid:goop — fill-goop-barrel
  // produces the goop-barrel item instead, so it's not a candidate here at all.
  assert.match(goop.unresolvedReason ?? "", /empty-goop-barrel/);
});

test("recipeSelections can still force a barrel-fill/empty recipe explicitly (override always trusted) (#55)", async () => {
  const result = await calculateProductionChain(
    { recipeName: "goop-user", targetRatePerSecond: 1, recipeSelections: { "fluid:goop": "empty-goop-barrel" } },
    deps(),
  );
  const goop = byKey(result.nodes, "fluid:goop");
  assert.equal(goop.kind, "recipe");
  assert.equal(goop.recipeName, "empty-goop-barrel");
});
