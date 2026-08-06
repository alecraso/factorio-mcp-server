import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchChangelog } from "./index.js";

let cacheHome: string;
let originalXdgCacheHome: string | undefined;

const FIXTURE = `---------------------------------------------------------------------------------------------------
Version: 2.0.7
Date: 21. 05. 2025
  Modding:
    - Added procession and procession-layer-inheritance-group prototypes.
---------------------------------------------------------------------------------------------------
Version: 2.0.6
Date: 14. 05. 2025
  Changes:
    - Reduced early game max enemy expansion group size from 20 to 10.
---------------------------------------------------------------------------------------------------
Version: 1.1.110
Date: 01. 02. 2024
  Bugfixes:
    - Fixed enemy expansion group pathing near cliffs.
`;

beforeEach(async () => {
  originalXdgCacheHome = process.env.XDG_CACHE_HOME;
  cacheHome = await mkdtemp(join(tmpdir(), "factorio-mcp-cache-test-"));
  process.env.XDG_CACHE_HOME = cacheHome;

  mock.method(globalThis, "fetch", async () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { get: () => null },
    text: async () => FIXTURE,
  }));
});

afterEach(async () => {
  mock.restoreAll();
  process.env.XDG_CACHE_HOME = originalXdgCacheHome;
  await rm(cacheHome, { recursive: true, force: true });
});

test("finds entries by case-insensitive substring", async () => {
  const result = await searchChangelog("PROCESSION");
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].version, "2.0.7");
});

test("matches the same word across different versions", async () => {
  const result = await searchChangelog("expansion group");
  const versions = result.entries.map((e) => e.version).sort();
  assert.deepEqual(versions, ["1.1.110", "2.0.6"]);
});

test("sinceVersion excludes older matches", async () => {
  const result = await searchChangelog("expansion group", { sinceVersion: "2.0.0" });
  assert.deepEqual(
    result.entries.map((e) => e.version),
    ["2.0.6"],
  );
});

test("category filter is an exact, case-insensitive match", async () => {
  const result = await searchChangelog("expansion group", { category: "bugfixes" });
  assert.deepEqual(
    result.entries.map((e) => e.version),
    ["1.1.110"],
  );
});

test("returns no matches, not a throw, for a query nothing matches", async () => {
  const result = await searchChangelog("totally-not-a-real-changelog-term");
  assert.deepEqual(result.entries, []);
  assert.equal(result.truncated, false);
});

test("truncated is true and results are capped when limit is exceeded", async () => {
  const result = await searchChangelog("expansion group", { limit: 1 });
  assert.equal(result.entries.length, 1);
  assert.equal(result.truncated, true);
});
