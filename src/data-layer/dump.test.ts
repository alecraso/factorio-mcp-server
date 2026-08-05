import { test } from "node:test";
import assert from "node:assert/strict";
import { detectFactorioInstall } from "./install.js";
import { dumpDataRaw, dumpPrototypeLocale, getFactorioVersionQuick } from "./dump.js";

// Deliberately not mocked: this runs the real `factorio --dump-data` against
// whatever install is actually on the machine (see install.ts/README), and
// asserts on real prototype data. Skips cleanly wherever no install is
// present (e.g. CI) rather than faking a game we don't have.
const install = detectFactorioInstall();
const skip = install === null ? "no local Factorio install detected" : false;

test("getFactorioVersionQuick returns a semver-looking string", { skip }, async () => {
  const version = await getFactorioVersionQuick(install!);
  assert.match(version, /^\d+\.\d+\.\d+$/);
});

test("dumpDataRaw produces real, correct recipe and beacon prototype data", { skip }, async () => {
  const result = await dumpDataRaw(install!);

  assert.match(result.factorioVersion, /^\d+\.\d+\.\d+$/);

  const ironGearWheel = result.dataRaw.recipe?.["iron-gear-wheel"] as {
    ingredients: { type: string; name: string; amount: number }[];
    results: { type: string; name: string; amount: number }[];
  };
  assert.deepEqual(ironGearWheel.ingredients, [{ type: "item", name: "iron-plate", amount: 2 }]);
  assert.deepEqual(ironGearWheel.results, [{ type: "item", name: "iron-gear-wheel", amount: 1 }]);

  // Anchors the Factorio 2.0 beacon diminishing-returns formula (flagged for
  // the ratio calculator ticket) to real prototype data, not memory.
  const beacon = result.dataRaw.beacon?.beacon as { distribution_effectivity: number };
  assert.equal(beacon.distribution_effectivity, 1.5);
});

test("dumpPrototypeLocale produces real, correct display text", { skip }, async () => {
  const locale = await dumpPrototypeLocale(install!);

  assert.equal(locale.item?.names?.foundation, "Foundation");
  assert.match(locale.item?.descriptions?.foundation ?? "", /heat shielding/);
});
