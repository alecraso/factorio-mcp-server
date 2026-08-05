import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lookupApi } from "./index.js";

let cacheHome: string;
let originalXdgCacheHome: string | undefined;

const RUNTIME_DOC = {
  application_version: "2.1.12",
  api_version: 6,
  stage: "runtime",
  classes: [{ name: "LuaEntity" }],
  // Deliberately also present in prototype.types below, to exercise the
  // "a name can appear in more than one section" case.
  concepts: [{ name: "ItemIDAndCount" }],
};

const PROTOTYPE_DOC = {
  application_version: "2.1.12",
  api_version: 6,
  stage: "prototype",
  prototypes: [{ name: "RecipePrototype" }],
  types: [{ name: "ItemIDAndCount" }],
};

beforeEach(async () => {
  originalXdgCacheHome = process.env.XDG_CACHE_HOME;
  cacheHome = await mkdtemp(join(tmpdir(), "factorio-mcp-cache-test-"));
  process.env.XDG_CACHE_HOME = cacheHome;

  mock.method(globalThis, "fetch", async (url: string | URL) => {
    const body = String(url).includes("runtime-api.json") ? RUNTIME_DOC : PROTOTYPE_DOC;
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => null },
      text: async () => JSON.stringify(body),
    } as unknown as Response;
  });
});

afterEach(async () => {
  mock.restoreAll();
  process.env.XDG_CACHE_HOME = originalXdgCacheHome;
  await rm(cacheHome, { recursive: true, force: true });
});

test("finds a runtime-only class", async () => {
  const result = await lookupApi("LuaEntity");
  assert.deepEqual(
    result.matches.map((m) => m.section),
    ["runtime.classes"],
  );
});

test("finds a prototype-only entry", async () => {
  const result = await lookupApi("RecipePrototype");
  assert.deepEqual(
    result.matches.map((m) => m.section),
    ["prototype.prototypes"],
  );
});

test("returns every section a name appears in, not just the first", async () => {
  const result = await lookupApi("ItemIDAndCount");
  assert.deepEqual(
    result.matches.map((m) => m.section).sort(),
    ["prototype.types", "runtime.concepts"],
  );
});

test("returns no matches for an unknown name, without throwing", async () => {
  const result = await lookupApi("TotallyNotARealName");
  assert.deepEqual(result.matches, []);
});
