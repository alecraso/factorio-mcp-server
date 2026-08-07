import { test } from "node:test";
import assert from "node:assert/strict";
import { listPrototypesOfType, lookupPrototype } from "./index.js";

// Deliberately not mocked: getDataRaw() resolves to whatever this machine
// actually has (live install, or the vendored static snapshot as a
// fallback) — both are real data, so unlike dump.test.ts's real-install
// tests, these never need to skip.

test("listPrototypesOfType lists every planet, sorted, with the requested type echoed back", async () => {
  const result = await listPrototypesOfType("planet");
  assert.equal(result.type, "planet");
  const names = result.prototypes.map((p) => p.name);
  assert.deepEqual(names, [...names].sort());
  assert.ok(names.includes("nauvis"));
  assert.ok(names.includes("vulcanus"));
});

test("listPrototypesOfType returns displayName as a string or null, never crashing either way", async () => {
  const result = await listPrototypesOfType("planet");
  const nauvis = result.prototypes.find((p) => p.name === "nauvis");
  assert.ok(nauvis);
  assert.ok(nauvis.displayName === null || typeof nauvis.displayName === "string");
});

test("listPrototypesOfType throws a clear error for an unknown type", async () => {
  await assert.rejects(() => listPrototypesOfType("not-a-real-prototype-type"), /No prototype type/);
});

test("lookupPrototype returns the full object when fields is omitted", async () => {
  const { prototype, availableFields } = await lookupPrototype("planet", "nauvis");
  assert.ok((prototype as Record<string, unknown>).map_gen_settings !== undefined);
  assert.equal(availableFields, undefined);
});

test("lookupPrototype scopes to just the requested top-level keys when fields is given", async () => {
  const { prototype, availableFields } = await lookupPrototype("planet", "nauvis", { fields: ["gravity_pull", "distance"] });
  assert.deepEqual(prototype, {
    gravity_pull: (prototype as Record<string, unknown>).gravity_pull,
    distance: (prototype as Record<string, unknown>).distance,
  });
  assert.equal(Object.keys(prototype as object).length, 2);
  const scopedSize = JSON.stringify(prototype).length;
  const fullSize = JSON.stringify((await lookupPrototype("planet", "nauvis")).prototype).length;
  assert.ok(scopedSize < fullSize, "scoped result should be meaningfully smaller than the full object");
  assert.ok(availableFields?.includes("map_gen_settings"), "availableFields should list keys beyond the requested slice");
});

test("lookupPrototype silently drops requested fields that don't exist on the prototype", async () => {
  const { prototype } = await lookupPrototype("planet", "nauvis", { fields: ["gravity_pull", "not-a-real-field"] });
  assert.deepEqual(Object.keys(prototype as object), ["gravity_pull"]);
});
