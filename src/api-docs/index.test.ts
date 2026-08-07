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
  classes: [
    { name: "LuaEntity" },
    {
      name: "LuaRendering",
      methods: [{ name: "draw_sprite" }],
    },
    {
      name: "LuaGameScript",
      // Deliberately shares a method name with another class, to exercise
      // "more than one match within the same section".
      methods: [{ name: "reset" }],
    },
    {
      name: "LuaSurface",
      description: "A domain of the world.",
      methods: [{ name: "reset" }, { name: "find_entities" }],
      attributes: [{ name: "name" }, { name: "index" }],
      operators: [{ name: "index" }],
    },
  ],
  // Deliberately also present in prototype.types below, to exercise the
  // "a name can appear in more than one section" case.
  concepts: [{ name: "ItemIDAndCount" }],
  events: [{ name: "on_space_platform_changed_state" }],
  defines: [
    { name: "space_platform_state" },
    {
      name: "riding",
      subkeys: [{ name: "direction" }, { name: "acceleration" }],
    },
    // Deliberately shares a name with the nested riding.direction above, to
    // exercise disambiguation via the returned dotted path.
    { name: "direction" },
  ],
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

test("finds an event by name", async () => {
  const result = await lookupApi("on_space_platform_changed_state");
  assert.deepEqual(
    result.matches.map((m) => m.section),
    ["runtime.events"],
  );
});

test("finds a top-level defines group by name", async () => {
  const result = await lookupApi("space_platform_state");
  assert.deepEqual(result.matches, [{ section: "runtime.defines", entry: { name: "space_platform_state" }, context: "space_platform_state" }]);
});

test("finds a nested defines group by its own bare name, tagged with its full dotted path", async () => {
  const result = await lookupApi("acceleration");
  assert.deepEqual(result.matches, [{ section: "runtime.defines", entry: { name: "acceleration" }, context: "riding.acceleration" }]);
});

test("returns every defines match when a name exists both nested and top-level", async () => {
  const result = await lookupApi("direction");
  const contexts = result.matches.map((m) => m.context).sort();
  assert.deepEqual(contexts, ["direction", "riding.direction"]);
});

test("finds a class method by its own bare name, tagged with the owning class", async () => {
  const result = await lookupApi("draw_sprite");
  assert.deepEqual(result.matches, [{ section: "runtime.methods", entry: { name: "draw_sprite" }, context: "LuaRendering" }]);
});

test("finds every class that declares a same-named method, not just the first", async () => {
  const result = await lookupApi("reset");
  const contexts = result.matches.map((m) => m.context).sort();
  assert.deepEqual(contexts, ["LuaGameScript", "LuaSurface"]);
});

test("returns the full class doc when section is omitted", async () => {
  const result = await lookupApi("LuaSurface");
  const entry = result.matches[0].entry as Record<string, unknown>;
  assert.equal((entry.methods as unknown[]).length, 2);
  assert.equal((entry.attributes as unknown[]).length, 2);
  assert.ok(entry.operators);
});

test('section: "attributes" drops methods and operators from a class match, keeps the rest', async () => {
  const result = await lookupApi("LuaSurface", { section: "attributes" });
  const entry = result.matches[0].entry as Record<string, unknown>;
  assert.equal(entry.name, "LuaSurface");
  assert.equal(entry.description, "A domain of the world.");
  assert.deepEqual(entry.attributes, [{ name: "name" }, { name: "index" }]);
  assert.equal(entry.methods, undefined);
  assert.equal(entry.operators, undefined);
});

test('section: "methods" drops attributes and operators from a class match, keeps the rest', async () => {
  const result = await lookupApi("LuaSurface", { section: "methods" });
  const entry = result.matches[0].entry as Record<string, unknown>;
  assert.deepEqual(entry.methods, [{ name: "reset" }, { name: "find_entities" }]);
  assert.equal(entry.attributes, undefined);
  assert.equal(entry.operators, undefined);
});

test("section scoping only affects class matches, not other sections", async () => {
  const result = await lookupApi("draw_sprite", { section: "attributes" });
  assert.deepEqual(result.matches, [{ section: "runtime.methods", entry: { name: "draw_sprite" }, context: "LuaRendering" }]);
});
