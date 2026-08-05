import { homedir } from "node:os";
import { join } from "node:path";
import { detectFactorioInstall } from "./install.js";
import { dumpDataRaw, getFactorioVersionQuick } from "./dump.js";
import { getEnabledModsQuick } from "./mods.js";
import { cacheKey, readCachedDump, writeCachedDump } from "./cache.js";
import { loadStaticFallback } from "./static-fallback.js";
import type { DataRawResult } from "./types.js";

const DEFAULT_MOD_DIRECTORY = join(homedir(), "Library", "Application Support", "factorio", "mods");

let cached: DataRawResult | null = null;

async function loadLive(): Promise<DataRawResult | null> {
  const install = detectFactorioInstall();
  if (!install) return null;

  // Best-effort: only wired up for the macOS default mod-directory location
  // today. A missing/unreadable mods dir just falls back to vanilla+expansion.
  const modDirectory = process.platform === "darwin" ? DEFAULT_MOD_DIRECTORY : undefined;

  // Cheap pre-check (~50ms) so an unchanged install hits the on-disk cache
  // instead of paying for a full --dump-data run (several seconds) on every
  // process start.
  const quickVersion = await getFactorioVersionQuick(install);
  const quickMods = modDirectory ? await getEnabledModsQuick(modDirectory, quickVersion) : [];
  const quickKey = cacheKey(quickVersion, quickMods);
  const quickHit = await readCachedDump(quickKey);
  if (quickHit) return quickHit;

  const dump = await dumpDataRaw(install, { modDirectory });
  const key = cacheKey(dump.factorioVersion, dump.mods);

  const result: DataRawResult = {
    dataRaw: dump.dataRaw,
    source: {
      kind: "live",
      factorioVersion: dump.factorioVersion,
      mods: dump.mods,
      dumpedAt: new Date().toISOString(),
    },
  };
  await writeCachedDump(key, result);
  return result;
}

/**
 * Loads recipe/prototype data, live-from-install first, static-vendored
 * fallback second. Memoized for the process lifetime — call
 * `invalidateDataRaw()` if a fresh dump is ever needed mid-session.
 */
export async function getDataRaw(): Promise<DataRawResult> {
  if (cached) return cached;

  const live = await loadLive().catch(() => null);
  if (live) {
    cached = live;
    return cached;
  }

  const fallback = await loadStaticFallback();
  if (fallback) {
    cached = fallback;
    return cached;
  }

  throw new Error(
    "No Factorio data source available: no local install was detected (or the dump failed) " +
      "and no static fallback snapshot is vendored yet. Set FACTORIO_BINARY_PATH to point at " +
      "a Factorio binary, or see src/data-layer/static-fallback.ts for how to add a vendored snapshot.",
  );
}

export function invalidateDataRaw(): void {
  cached = null;
}

export async function lookupPrototype(
  type: string,
  name: string,
): Promise<{ source: DataRawResult["source"]; prototype: unknown }> {
  const { dataRaw, source } = await getDataRaw();
  const bucket = dataRaw[type];
  const prototype = bucket?.[name];
  if (!prototype) {
    throw new Error(`No prototype found for type "${type}", name "${name}".`);
  }
  return { source, prototype };
}

export async function lookupRecipe(name: string): Promise<{ source: DataRawResult["source"]; recipe: unknown }> {
  const { dataRaw, source } = await getDataRaw();
  const recipe = dataRaw.recipe?.[name];
  if (!recipe) {
    throw new Error(`No recipe found named "${name}".`);
  }
  return { source, recipe };
}

export async function searchPrototype(
  name: string,
): Promise<{ source: DataRawResult["source"]; matches: { type: string; name: string }[] }> {
  const { dataRaw, source } = await getDataRaw();
  const matches: { type: string; name: string }[] = [];
  for (const [type, bucket] of Object.entries(dataRaw)) {
    if (name in bucket) matches.push({ type, name });
  }
  return { source, matches };
}
