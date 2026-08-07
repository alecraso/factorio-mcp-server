import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateRatio, productivityAdjustedAmount, type CalculateRatioDeps } from "./ratio.js";
import { listPlanetResources } from "./planets.js";
import type { DataRaw, DataRawResult } from "./types.js";

const SOURCE: DataRawResult["source"] = {
  kind: "live",
  factorioVersion: "2.1.12",
  mods: [],
  dumpedAt: "2026-08-05T00:00:00.000Z",
};

// A recipe with a byproduct exempt from productivity (mirrors the real
// quantum-processor/fluoroketone-hot case that surfaced this as a bug), one
// slow machine and one fast machine with a built-in productivity bonus
// (mirrors Foundry/Electromagnetic Plant), and modules/beacon fixtures.
const DATA_RAW: DataRaw = {
  recipe: {
    widget: {
      categories: ["crafting-with-fluid"],
      ingredients: [{ type: "item", name: "iron-plate", amount: 2 }],
      results: [
        { type: "item", name: "widget", amount: 1 },
        { type: "fluid", name: "byproduct-fluid", amount: 4, ignored_by_productivity: 4 },
      ],
      energy_required: 10,
    },
    // Mirrors kovarex-enrichment-process: two results, neither named the
    // same as the recipe, disambiguated only by main_product.
    "dual-output": {
      categories: ["crafting-with-fluid"],
      ingredients: [{ type: "item", name: "iron-plate", amount: 1 }],
      results: [
        { type: "item", name: "product-a", amount: 2 },
        { type: "item", name: "product-b", amount: 3 },
      ],
      main_product: "product-b",
      energy_required: 5,
    },
    // No main_product and no result named the same as the recipe — should
    // fall back to the first-listed result as a last resort.
    "dual-output-no-main": {
      categories: ["crafting-with-fluid"],
      ingredients: [],
      results: [
        { type: "item", name: "alpha", amount: 5 },
        { type: "item", name: "beta", amount: 7 },
      ],
      energy_required: 5,
    },
    // For planetName tests: raw-ore is both minable AND has a recipe
    // producer (mirrors e.g. sulfuric-acid, which has both a Vulcanus
    // geyser and a normal chemistry recipe) — should never be flagged as
    // unavailable even off-planet, since the recipe producer is real.
    "raw-widget": {
      categories: ["crafting-with-fluid"],
      ingredients: [
        { type: "item", name: "raw-ore", amount: 1 },
        { type: "fluid", name: "special-fluid", amount: 1 },
      ],
      results: [{ type: "item", name: "raw-widget", amount: 1 }],
      energy_required: 1,
    },
    "raw-ore-recipe": {
      categories: ["crafting-with-fluid"],
      ingredients: [{ type: "item", name: "iron-plate", amount: 1 }],
      results: [{ type: "item", name: "raw-ore", amount: 1 }],
      energy_required: 1,
    },
  },
  resource: {
    "raw-ore-patch": { category: "basic-solid", minable: { mining_time: 1, result: "raw-ore" } },
  },
  tile: {
    // special-fluid has NO recipe producer — tile-pumping is its only source.
    "special-fluid-tile": { fluid: "special-fluid" },
  },
  planet: {
    "ore-planet": {
      map_gen_settings: {
        autoplace_settings: {
          entity: { settings: { "raw-ore-patch": {} } },
          tile: { settings: { "special-fluid-tile": {} } },
        },
      },
    },
    "bare-planet": {
      map_gen_settings: {
        autoplace_settings: { entity: { settings: {} }, tile: { settings: {} } },
      },
    },
  },
  "assembling-machine": {
    "slow-machine": {
      crafting_speed: 1,
      crafting_categories: ["crafting-with-fluid"],
      module_slots: 2,
      allowed_effects: ["speed", "productivity"],
    },
    "fast-machine": {
      crafting_speed: 2,
      crafting_categories: ["crafting-with-fluid"],
      module_slots: 2,
      allowed_effects: ["speed", "productivity"],
      effect_receiver: { base_effect: { productivity: 0.5 } },
      energy_usage: "100kW",
    },
  },
  module: {
    "prod-mod": { effect: { productivity: 0.1, speed: -0.05 } },
    "speed-mod": { effect: { speed: 0.2, quality: 0.1 } },
  },
  beacon: {
    beacon: { distribution_effectivity: 1.5, profile: [1, 0.7071, 0.5773] },
  },
};

function deps(dataRaw: DataRaw = DATA_RAW): CalculateRatioDeps {
  const getDataRaw = async () => ({ dataRaw, source: SOURCE });
  const getLocaleData = async () => null;
  return {
    getDataRaw,
    getLocaleData,
    listPlanetResources: (planetName: string) => listPlanetResources(planetName, { getDataRaw, getLocaleData }),
  };
}

test("auto-picks the highest-crafting-speed compatible machine when none is named", async () => {
  const result = await calculateRatio({ recipeName: "widget", targetRatePerSecond: 1 }, deps());
  assert.equal(result.machine.name, "fast-machine");
  assert.equal(result.machine.autoSelected, true);
});

test("uses the explicitly named machine even when a faster one exists", async () => {
  const result = await calculateRatio(
    { recipeName: "widget", targetRatePerSecond: 1, machineName: "slow-machine" },
    deps(),
  );
  assert.equal(result.machine.name, "slow-machine");
  assert.equal(result.machine.autoSelected, false);
});

test("throws when the named machine can't craft the recipe's categories", async () => {
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    "assembling-machine": {
      ...DATA_RAW["assembling-machine"],
      "wrong-machine": { crafting_speed: 5, crafting_categories: ["smelting"] },
    },
  };
  await assert.rejects(
    () => calculateRatio({ recipeName: "widget", targetRatePerSecond: 1, machineName: "wrong-machine" }, deps(dataRaw)),
    /cannot craft a recipe in categories/,
  );
});

test("applies a machine's built-in base_effect even with zero modules", async () => {
  const result = await calculateRatio(
    { recipeName: "widget", targetRatePerSecond: 1, machineName: "fast-machine" },
    deps(),
  );
  assert.equal(result.effects.productivity, 0.5);
  assert.equal(result.outputPerCycle, 1.5); // 1 * (1 + 0.5)
  assert.equal(result.craftCycleTimeSeconds, 5); // 10 energy_required / 2 crafting_speed
});

test("a result's ignored_by_productivity amount is exempt from the productivity bonus", async () => {
  const result = await calculateRatio(
    { recipeName: "widget", targetRatePerSecond: 1, machineName: "fast-machine" },
    deps(),
  );
  // cyclesPerSecond = targetRate / outputPerCycle = 1 / 1.5
  const cyclesPerSecond = 1 / 1.5;
  assert.ok(Math.abs(result.byproductRatesPerSecond[0].amount - 4 * cyclesPerSecond) < 1e-9);
});

test("module and base_effect productivity stack additively", async () => {
  const result = await calculateRatio(
    {
      recipeName: "widget",
      targetRatePerSecond: 1,
      machineName: "fast-machine",
      moduleNames: ["prod-mod"],
    },
    deps(),
  );
  assert.equal(result.effects.productivity, 0.6); // 0.5 base_effect + 0.1 module
});

test("beacon contribution uses distribution_effectivity * n * profile[n-1]", async () => {
  const result = await calculateRatio(
    {
      recipeName: "widget",
      targetRatePerSecond: 1,
      machineName: "slow-machine",
      beaconCount: 2,
      beaconModuleName: "prod-mod",
    },
    deps(),
  );
  // distribution_effectivity(1.5) * n(2) * profile[1](0.7071) = 2.1213
  const expectedBeaconMultiplier = 1.5 * 2 * 0.7071;
  const expectedProductivity = 0.1 * expectedBeaconMultiplier; // prod-mod's own productivity effect
  assert.ok(Math.abs(result.effects.productivity - expectedProductivity) < 1e-9);
});

test("throws when more modules are requested than the machine has slots", async () => {
  await assert.rejects(
    () =>
      calculateRatio(
        {
          recipeName: "widget",
          targetRatePerSecond: 1,
          machineName: "slow-machine",
          moduleNames: ["prod-mod", "prod-mod", "prod-mod"],
        },
        deps(),
      ),
    /has 2 module slot\(s\); 3 requested/,
  );
});

test("throws when a module's effect isn't in the machine's allowed_effects", async () => {
  await assert.rejects(
    () =>
      calculateRatio(
        { recipeName: "widget", targetRatePerSecond: 1, machineName: "slow-machine", moduleNames: ["speed-mod"] },
        deps(),
      ),
    /doesn't allow the "quality" effect/,
  );
});

test("throws a clear error for an unknown module", async () => {
  await assert.rejects(
    () =>
      calculateRatio(
        { recipeName: "widget", targetRatePerSecond: 1, moduleNames: ["not-a-real-module"] },
        deps(),
      ),
    /No module found named "not-a-real-module"/,
  );
});

test("throws a clear error for an unknown recipe", async () => {
  await assert.rejects(
    () => calculateRatio({ recipeName: "not-a-real-recipe", targetRatePerSecond: 1 }, deps()),
    /No recipe found named "not-a-real-recipe"/,
  );
});

test("throws when beaconCount is set without a beaconModuleName", async () => {
  await assert.rejects(
    () => calculateRatio({ recipeName: "widget", targetRatePerSecond: 1, beaconCount: 2 }, deps()),
    /beaconModuleName is required/,
  );
});

test("resolves the target result via main_product when set", async () => {
  const result = await calculateRatio({ recipeName: "dual-output", targetRatePerSecond: 1 }, deps());
  assert.equal(result.targetResult, "product-b");
});

test("falls back to the first-listed result when there's no main_product or same-name result", async () => {
  const result = await calculateRatio({ recipeName: "dual-output-no-main", targetRatePerSecond: 1 }, deps());
  assert.equal(result.targetResult, "alpha");
});

test("targetResultName overrides main_product", async () => {
  const result = await calculateRatio(
    { recipeName: "dual-output", targetRatePerSecond: 1, targetResultName: "product-a" },
    deps(),
  );
  assert.equal(result.targetResult, "product-a");
});

test("throws a clear error when targetResultName doesn't match any result", async () => {
  await assert.rejects(
    () =>
      calculateRatio(
        { recipeName: "dual-output", targetRatePerSecond: 1, targetResultName: "not-a-real-result" },
        deps(),
      ),
    /has no result named "not-a-real-result"/,
  );
});

test("throws a clear error when no machine can craft the recipe's categories at all", async () => {
  const dataRaw: DataRaw = {
    recipe: DATA_RAW.recipe,
    "assembling-machine": {},
  };
  await assert.rejects(
    () => calculateRatio({ recipeName: "widget", targetRatePerSecond: 1 }, deps(dataRaw)),
    /No crafting machine found for categories/,
  );
});

test("planetName omitted: unavailableOnPlanet is undefined", async () => {
  const result = await calculateRatio({ recipeName: "raw-widget", targetRatePerSecond: 1 }, deps());
  assert.equal(result.unavailableOnPlanet, undefined);
});

test("planetName given, ingredients' raw sources autoplace there: unavailableOnPlanet is undefined", async () => {
  const result = await calculateRatio({ recipeName: "raw-widget", targetRatePerSecond: 1, planetName: "ore-planet" }, deps());
  assert.equal(result.unavailableOnPlanet, undefined);
});

test("planetName given, a resource-only ingredient doesn't autoplace there: flagged in unavailableOnPlanet", async () => {
  // raw-ore is resource-locked here specifically because its recipe
  // producer (raw-ore-recipe) is temporarily removed for this case.
  const dataRaw: DataRaw = {
    ...DATA_RAW,
    recipe: Object.fromEntries(Object.entries(DATA_RAW.recipe).filter(([name]) => name !== "raw-ore-recipe")),
  };
  const result = await calculateRatio({ recipeName: "raw-widget", targetRatePerSecond: 1, planetName: "bare-planet" }, deps(dataRaw));
  const raw = result.unavailableOnPlanet?.find((u) => u.name === "raw-ore");
  assert.ok(raw, "expected raw-ore to be flagged");
  assert.match(raw.reason, /raw-ore-patch/);
  assert.match(raw.reason, /bare-planet/);
});

test("planetName given, an ingredient with a real recipe producer is never flagged even if its resource form is off-planet", async () => {
  // raw-ore-recipe is present here (unlike the test above) — raw-ore has a
  // genuine recipe producer, mirroring sulfuric-acid having both a Vulcanus
  // geyser and a normal chemistry recipe.
  const result = await calculateRatio({ recipeName: "raw-widget", targetRatePerSecond: 1, planetName: "bare-planet" }, deps());
  assert.equal(result.unavailableOnPlanet?.some((u) => u.name === "raw-ore"), false);
});

test("planetName given, a tile-pump-only fluid doesn't autoplace there: flagged in unavailableOnPlanet", async () => {
  const result = await calculateRatio({ recipeName: "raw-widget", targetRatePerSecond: 1, planetName: "bare-planet" }, deps());
  const fluid = result.unavailableOnPlanet?.find((u) => u.name === "special-fluid");
  assert.ok(fluid, "expected special-fluid to be flagged");
  assert.match(fluid.reason, /special-fluid-tile/);
  assert.match(fluid.reason, /bare-planet/);
});

test("productivityAdjustedAmount is unaffected when shared_probability is absent", () => {
  assert.equal(productivityAdjustedAmount({ type: "item", name: "x", amount: 2 }, 0.5), 3); // 2 * 1.5
});

test("productivityAdjustedAmount scales by shared_probability's width (#47, scrap-recycling's result shape)", () => {
  // mirrors scrap-recycling: amount 1, a 0.25-wide slice of the shared roll -> 0.25 expected per craft.
  const result = productivityAdjustedAmount({ type: "item", name: "gizmo", amount: 1, shared_probability: { min: 0, max: 0.25 } }, 0);
  assert.ok(Math.abs(result - 0.25) < 1e-9);
});

test("productivityAdjustedAmount composes shared_probability with a productivity bonus", () => {
  // amount 1, 50% productivity -> 1.5, then scaled by a 0.25-wide slice -> 0.375.
  const result = productivityAdjustedAmount({ type: "item", name: "gizmo", amount: 1, shared_probability: { min: 0, max: 0.25 } }, 0.5);
  assert.ok(Math.abs(result - 0.375) < 1e-9);
});
