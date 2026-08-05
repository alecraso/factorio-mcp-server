import { test } from "node:test";
import assert from "node:assert/strict";
import { listPlanetResources, listAllPlanetResources, type PlanetQueryDeps } from "./planets.js";
import type { DataRaw, DataRawResult, LocaleData } from "./types.js";

const SOURCE: DataRawResult["source"] = {
  kind: "live",
  factorioVersion: "2.1.12",
  mods: [],
  dumpedAt: "2026-08-05T00:00:00.000Z",
};

// Mirrors Vulcanus's real shape closely enough to exercise every branch:
// a proper `resource` prototype (tungsten-ore), a minable decorative entity
// that isn't type "resource" (big-volcanic-rock, mirroring the real rocks
// that also yield stone/ore), a non-minable decorative in the same autoplace
// list (should be skipped entirely), and a lava tile with `.fluid` set.
const VULCANUS_DATA_RAW: DataRaw = {
  planet: {
    vulcanus: {
      map_gen_settings: {
        autoplace_settings: {
          entity: {
            settings: {
              "tungsten-ore": {},
              "big-volcanic-rock": {},
              "ashland-lichen-tree": {},
            },
          },
          tile: {
            settings: {
              lava: {},
              "volcanic-soil-dark": {},
            },
          },
        },
      },
    },
    nauvis: {
      map_gen_settings: {
        autoplace_settings: {
          entity: { settings: { "iron-ore": {} } },
          tile: { settings: { water: {} } },
        },
      },
    },
  },
  resource: {
    "tungsten-ore": { category: "basic-solid", minable: { mining_time: 2, result: "tungsten-ore" } },
    "iron-ore": { category: "basic-solid", minable: { mining_time: 1, result: "iron-ore" } },
  },
  "simple-entity": {
    "big-volcanic-rock": {
      minable: {
        mining_time: 2,
        results: [
          { type: "item", name: "stone", amount: 5 },
          { type: "item", name: "tungsten-ore", amount: 3 },
        ],
      },
    },
    "ashland-lichen-tree": {},
  },
  tile: {
    lava: { fluid: "lava" },
    "volcanic-soil-dark": {},
    water: { fluid: "water" },
  },
};

const LOCALE: LocaleData = {
  item: { names: { "tungsten-ore": "Tungsten ore", "big-volcanic-rock": "Big volcanic rock" }, descriptions: {} },
};

function deps(dataRaw: DataRaw = VULCANUS_DATA_RAW, locale: LocaleData | null = LOCALE): PlanetQueryDeps {
  return {
    getDataRaw: async () => ({ dataRaw, source: SOURCE }),
    getLocaleData: async () => locale,
  };
}

test("listPlanetResources separates resource-type prototypes from other minable autoplaced entities", async () => {
  const result = await listPlanetResources("vulcanus", deps());

  assert.deepEqual(result.resources, [
    {
      name: "tungsten-ore",
      displayName: "Tungsten ore",
      minable: { miningTimeSeconds: 2, results: [{ type: "item", name: "tungsten-ore", amount: undefined }], requiredFluid: undefined },
    },
  ]);
  assert.deepEqual(result.otherMinableEntities, [
    {
      name: "big-volcanic-rock",
      displayName: "Big volcanic rock",
      type: "simple-entity",
      minable: {
        miningTimeSeconds: 2,
        results: [
          { type: "item", name: "stone", amount: 5 },
          { type: "item", name: "tungsten-ore", amount: 3 },
        ],
        requiredFluid: undefined,
      },
    },
  ]);
});

test("listPlanetResources skips autoplaced entities with no minable field at all", async () => {
  const result = await listPlanetResources("vulcanus", deps());
  assert.ok(!result.otherMinableEntities.some((e) => e.name === "ashland-lichen-tree"));
  assert.ok(!result.resources.some((r) => r.name === "ashland-lichen-tree"));
});

test("listPlanetResources derives pumpable tile fluids from the planet's autoplaced tiles", async () => {
  const result = await listPlanetResources("vulcanus", deps());
  assert.deepEqual(result.pumpableTileFluids, ["lava"]);
});

test("listPlanetResources throws for an unknown planet", async () => {
  await assert.rejects(() => listPlanetResources("not-a-real-planet", deps()), /No planet found named "not-a-real-planet"/);
});

test("listAllPlanetResources returns every planet in data.raw", async () => {
  const result = await listAllPlanetResources(deps());
  const names = result.planets.map((p) => p.planet).sort();
  assert.deepEqual(names, ["nauvis", "vulcanus"]);
  const nauvis = result.planets.find((p) => p.planet === "nauvis")!;
  assert.deepEqual(nauvis.pumpableTileFluids, ["water"]);
  assert.deepEqual(nauvis.resources.map((r) => r.name), ["iron-ore"]);
});
