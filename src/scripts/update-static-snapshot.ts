import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { detectFactorioInstall } from "../data-layer/install.js";
import { dumpDataRaw } from "../data-layer/dump.js";
import { BUILTIN_MODS } from "../data-layer/mods.js";
import type { DataSourceInfo } from "../data-layer/types.js";

const STATIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "static");

/**
 * Regenerates the vendored static/ snapshot from a legitimately-owned local
 * Factorio install. Deliberately dumps with no --mod-directory so the result
 * is vanilla + owned expansions only (never a contributor's personal mod
 * list) — see #14/#15 for why this snapshot exists and what it's scoped to.
 */
async function main(): Promise<void> {
  const install = detectFactorioInstall();
  if (!install) {
    throw new Error(
      "No local Factorio install found. Set FACTORIO_BINARY_PATH, or install to a default " +
        "location, before running this script.",
    );
  }
  if (install.isDemo) {
    throw new Error(
      "Detected install is the free demo build, which lacks Space Age prototype data. " +
        "Point FACTORIO_BINARY_PATH at a full (owned) install instead.",
    );
  }

  console.log(`Dumping data.raw from ${install.binaryPath} (vanilla + owned expansions, no mods)...`);
  const { dataRaw, factorioVersion, mods } = await dumpDataRaw(install);

  const unexpectedMods = mods.filter((m) => !BUILTIN_MODS.has(m.name));
  if (unexpectedMods.length > 0) {
    throw new Error(
      `This install has non-builtin mods enabled (${unexpectedMods.map((m) => m.name).join(", ")}). ` +
        "The vendored static snapshot must be mod-free — disable them and re-run.",
    );
  }

  const meta: Omit<DataSourceInfo, "kind"> = {
    factorioVersion,
    // Builtins (base/space-age/elevated-rails/quality/recycler) are implied
    // by factorioVersion, not tracked as mods — see DataSourceInfo.mods.
    mods: [],
    // wube/factorio-data tags its releases by exact version string.
    pinnedTag: factorioVersion,
    dumpedAt: new Date().toISOString(),
  };

  await mkdir(STATIC_DIR, { recursive: true });
  await writeFile(join(STATIC_DIR, "data-raw-dump.json"), JSON.stringify(dataRaw), "utf8");
  await writeFile(join(STATIC_DIR, "meta.json"), JSON.stringify(meta, null, 2), "utf8");

  console.log(
    `Wrote static/data-raw-dump.json + static/meta.json, pinned to Factorio ${factorioVersion} ` +
      `(factorio-data tag ${factorioVersion}).`,
  );
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
