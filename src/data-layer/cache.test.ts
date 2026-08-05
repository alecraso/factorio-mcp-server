import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheKey, readCachedDump, writeCachedDump } from "./cache.js";
import type { DataRawResult } from "./types.js";

let cacheHome: string;
let originalXdgCacheHome: string | undefined;

beforeEach(async () => {
  originalXdgCacheHome = process.env.XDG_CACHE_HOME;
  cacheHome = await mkdtemp(join(tmpdir(), "factorio-mcp-datacache-test-"));
  process.env.XDG_CACHE_HOME = cacheHome;
});

afterEach(async () => {
  process.env.XDG_CACHE_HOME = originalXdgCacheHome;
  await rm(cacheHome, { recursive: true, force: true });
});

test("cacheKey is stable regardless of mod list order", () => {
  const a = cacheKey("2.1.12", [
    { name: "flib", version: "0.47.1" },
    { name: "base", version: "2.1.12" },
  ]);
  const b = cacheKey("2.1.12", [
    { name: "base", version: "2.1.12" },
    { name: "flib", version: "0.47.1" },
  ]);
  assert.equal(a, b);
});

test("cacheKey differs when a mod version changes", () => {
  const a = cacheKey("2.1.12", [{ name: "flib", version: "0.47.1" }]);
  const b = cacheKey("2.1.12", [{ name: "flib", version: "0.47.2" }]);
  assert.notEqual(a, b);
});

test("readCachedDump returns null when nothing is cached yet", async () => {
  assert.equal(await readCachedDump("nonexistent-key"), null);
});

test("writeCachedDump then readCachedDump round-trips the result", async () => {
  const key = cacheKey("2.1.12", []);
  const result: DataRawResult = {
    dataRaw: { recipe: { "iron-gear-wheel": { type: "recipe", name: "iron-gear-wheel" } } },
    source: { kind: "live", factorioVersion: "2.1.12", mods: [], dumpedAt: new Date().toISOString() },
  };

  await writeCachedDump(key, result);
  const roundTripped = await readCachedDump(key);

  assert.deepEqual(roundTripped, result);
});
