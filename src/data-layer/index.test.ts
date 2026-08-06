import { test } from "node:test";
import assert from "node:assert/strict";
import { listPrototypesOfType } from "./index.js";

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
