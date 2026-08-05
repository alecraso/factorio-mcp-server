import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { listMods, getMod } from "./index.js";

const FIXTURE_RESULTS = [
  { name: "RateCalculator", title: "Rate Calculator", summary: "Calculate production rates.", category: "utilities" },
  { name: "flib", title: "Factorio Library", summary: "A shared library for mod devs.", category: "utilities" },
  { name: "AlienBiomes", title: "Alien Biomes", summary: "Reskins terrain.", category: "tweaks" },
];

function fakeResponse(body: unknown): Response {
  return { ok: true, status: 200, statusText: "OK", json: async () => body } as unknown as Response;
}

afterEach(() => {
  mock.restoreAll();
});

test("listMods builds query params for namelist, sort, hideDeprecated, and version", async () => {
  let requestedUrl = "";
  mock.method(globalThis, "fetch", async (url: string | URL) => {
    requestedUrl = String(url);
    return fakeResponse({ pagination: {}, results: [] });
  });

  await listMods({
    namelist: ["RateCalculator", "flib"],
    sort: "updated_at",
    sortOrder: "asc",
    hideDeprecated: false,
    factorioVersion: "2.1.12",
  });

  const url = new URL(requestedUrl);
  assert.deepEqual(url.searchParams.getAll("namelist"), ["RateCalculator", "flib"]);
  assert.equal(url.searchParams.get("sort"), "updated_at");
  assert.equal(url.searchParams.get("sort_order"), "asc");
  assert.equal(url.searchParams.get("hide_deprecated"), "false");
  assert.equal(url.searchParams.get("version"), "2.1.12");
});

test("listMods query filter matches name/title/summary case-insensitively", async () => {
  mock.method(globalThis, "fetch", async () => fakeResponse({ pagination: {}, results: FIXTURE_RESULTS }));

  const result = await listMods({ query: "PRODUCTION RATES" });

  assert.equal(result.filtered, true);
  assert.deepEqual(
    result.results.map((r) => r.name),
    ["RateCalculator"],
  );
});

test("listMods category filter is an exact match, combinable with query", async () => {
  mock.method(globalThis, "fetch", async () => fakeResponse({ pagination: {}, results: FIXTURE_RESULTS }));

  const result = await listMods({ category: "utilities", query: "library" });

  assert.deepEqual(
    result.results.map((r) => r.name),
    ["flib"],
  );
});

test("listMods with no query/category leaves results untouched", async () => {
  mock.method(globalThis, "fetch", async () => fakeResponse({ pagination: {}, results: FIXTURE_RESULTS }));

  const result = await listMods({});

  assert.equal(result.filtered, false);
  assert.equal(result.results.length, 3);
});

test("getMod hits the base path by default and /full when requested", async () => {
  const requestedUrls: string[] = [];
  mock.method(globalThis, "fetch", async (url: string | URL) => {
    requestedUrls.push(String(url));
    return fakeResponse({ name: "RateCalculator" });
  });

  await getMod("RateCalculator");
  await getMod("RateCalculator", true);

  assert.equal(requestedUrls[0], "https://mods.factorio.com/api/mods/RateCalculator");
  assert.equal(requestedUrls[1], "https://mods.factorio.com/api/mods/RateCalculator/full");
});
