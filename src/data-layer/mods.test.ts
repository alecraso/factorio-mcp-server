import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getEnabledModsQuick } from "./mods.js";

let modDir: string;

beforeEach(async () => {
  modDir = await mkdtemp(join(tmpdir(), "factorio-mcp-mods-test-"));
});

afterEach(async () => {
  await rm(modDir, { recursive: true, force: true });
});

test("resolves builtin mod versions to the factorio version, third-party from filename", async () => {
  await writeFile(
    join(modDir, "mod-list.json"),
    JSON.stringify({
      mods: [
        { name: "base", enabled: true },
        { name: "space-age", enabled: true },
        { name: "RateCalculator", enabled: true },
        { name: "SomeDisabledMod", enabled: false },
      ],
    }),
  );
  await writeFile(join(modDir, "RateCalculator_3.4.1.zip"), "");
  await writeFile(join(modDir, "SomeDisabledMod_1.0.0.zip"), "");

  const mods = await getEnabledModsQuick(modDir, "2.1.12");
  const byName = Object.fromEntries(mods.map((m) => [m.name, m.version]));

  assert.deepEqual(byName, {
    RateCalculator: "3.4.1",
    base: "2.1.12",
    "space-age": "2.1.12",
  });
  assert.equal(mods.length, 3);
});

test("falls back to 'unknown' for an enabled third-party mod with no matching file", async () => {
  await writeFile(
    join(modDir, "mod-list.json"),
    JSON.stringify({ mods: [{ name: "GhostMod", enabled: true }] }),
  );

  const mods = await getEnabledModsQuick(modDir, "2.1.12");

  assert.deepEqual(mods, [{ name: "GhostMod", version: "unknown" }]);
});

test("returns an empty list, not a throw, when mod-list.json is missing", async () => {
  const mods = await getEnabledModsQuick(modDir, "2.1.12");
  assert.deepEqual(mods, []);
});
