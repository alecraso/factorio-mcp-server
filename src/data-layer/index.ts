import { detectFactorioInstall, defaultModDirectory, type FactorioInstall } from "./install.js";
import { dumpDataRaw, dumpPrototypeLocale, getFactorioVersionQuick } from "./dump.js";
import { getEnabledModsQuick } from "./mods.js";
import {
  cacheKey,
  readCachedDump,
  writeCachedDump,
  readCachedLocale,
  writeCachedLocale,
} from "./cache.js";
import { loadStaticFallback } from "./static-fallback.js";
import type { DataRawResult, LocaleData } from "./types.js";

let cached: DataRawResult | null = null;
let cachedLocale: LocaleData | null = null;

interface LiveContext {
  install: FactorioInstall;
  modDirectory: string | undefined;
  key: string;
}

async function resolveLiveContext(): Promise<LiveContext | null> {
  const install = detectFactorioInstall();
  if (!install) return null;

  // Best-effort: defaultModDirectory() covers macOS/Linux/Windows (see #16),
  // but an unrecognized platform or a Windows host missing APPDATA still
  // comes back undefined — log it so "mods silently excluded from the dump"
  // has a visible cause instead of quietly-wrong data.
  const modDirectory = defaultModDirectory();
  if (!modDirectory) {
    console.error(
      `factorio-mcp-server: could not determine a default mod directory for platform "${process.platform}" — ` +
        "dumping vanilla + expansion data only; any enabled third-party mods will not be reflected. " +
        "No workaround yet for this platform.",
    );
  }

  // Cheap pre-check (~50ms) so an unchanged install hits the on-disk cache
  // instead of paying for a full dump run (several seconds) every time.
  const quickVersion = await getFactorioVersionQuick(install);
  const quickMods = modDirectory ? await getEnabledModsQuick(modDirectory, quickVersion) : [];
  return { install, modDirectory, key: cacheKey(quickVersion, quickMods) };
}

async function loadLive(): Promise<DataRawResult | null> {
  const ctx = await resolveLiveContext();
  if (!ctx) return null;

  const quickHit = await readCachedDump(ctx.key);
  if (quickHit) return quickHit;

  const dump = await dumpDataRaw(ctx.install, { modDirectory: ctx.modDirectory });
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
    "No Factorio data source available: no local install was detected (or the dump failed), " +
      "and the vendored static fallback snapshot could not be loaded (static/data-raw-dump.json " +
      "and static/meta.json are missing or corrupt). Set FACTORIO_BINARY_PATH to point at a " +
      "Factorio binary, or run `npm run update-static-snapshot` to (re)generate the vendored files.",
  );
}

export function invalidateDataRaw(): void {
  cached = null;
  cachedLocale = null;
}

/**
 * Best-effort display names/descriptions for the current data source.
 * Returns null when there's no live install to pull locale text from (e.g.
 * the static fallback, which doesn't vendor locale data either) — callers
 * should treat this as "no description available", not an error.
 */
export async function getLocaleData(): Promise<LocaleData | null> {
  if (cachedLocale) return cachedLocale;

  const { source } = await getDataRaw();
  if (source.kind !== "live") return null;

  const ctx = await resolveLiveContext();
  if (!ctx) return null;

  const quickHit = await readCachedLocale(ctx.key);
  if (quickHit) {
    cachedLocale = quickHit;
    return cachedLocale;
  }

  const locale = await dumpPrototypeLocale(ctx.install, { modDirectory: ctx.modDirectory });
  await writeCachedLocale(ctx.key, locale);
  cachedLocale = locale;
  return cachedLocale;
}

/**
 * When `fields` is given, scopes the returned prototype down to just those
 * top-level keys — some prototypes (a `procession` with a large `timeline`,
 * `LuaSurface`-scale entities) run tens of KB when most of that is a single
 * field the caller doesn't need. `availableFields` always lists every
 * top-level key on the full object, fields param or not, so a scoped
 * response still tells the caller what else they could ask for next.
 */
function scopePrototypeFields(prototype: Record<string, unknown>, fields: string[] | undefined): Record<string, unknown> {
  if (!fields || fields.length === 0) return prototype;
  const scoped: Record<string, unknown> = {};
  for (const field of fields) {
    if (field in prototype) scoped[field] = prototype[field];
  }
  return scoped;
}

export async function lookupPrototype(
  type: string,
  name: string,
  options: { fields?: string[] } = {},
): Promise<{ source: DataRawResult["source"]; prototype: unknown; availableFields?: string[] }> {
  const { dataRaw, source } = await getDataRaw();
  const bucket = dataRaw[type];
  const prototype = bucket?.[name];
  if (!prototype) {
    throw new Error(`No prototype found for type "${type}", name "${name}".`);
  }
  if (!options.fields || options.fields.length === 0) {
    return { source, prototype };
  }
  const full = prototype as Record<string, unknown>;
  return { source, prototype: scopePrototypeFields(full, options.fields), availableFields: Object.keys(full) };
}

export async function lookupRecipe(name: string): Promise<{ source: DataRawResult["source"]; recipe: unknown }> {
  const { dataRaw, source } = await getDataRaw();
  const recipe = dataRaw.recipe?.[name];
  if (!recipe) {
    throw new Error(`No recipe found named "${name}".`);
  }
  return { source, recipe };
}

export interface ListPrototypesOfTypeResult {
  type: string;
  prototypes: { name: string; displayName: string | null }[];
  source: DataRawResult["source"];
}

/**
 * Every prototype name of a given data.raw type — e.g. every `procession`
 * definition, not just ones you already know the name of. Complements
 * lookupPrototype (exact type+name) and searchPrototype (name/substring
 * across all types): this is "browse everything of type X" instead.
 *
 * Looks up displayName directly against `locale[type]` rather than going
 * through summary.ts's lookupLocaleText, which only checks a fixed
 * item/recipe/entity/tile/technology/fluid priority list — wrong tool here
 * since `type` is caller-supplied and often outside that shortlist
 * (procession, planet, space-connection, quality, ...).
 */
export async function listPrototypesOfType(type: string): Promise<ListPrototypesOfTypeResult> {
  const { dataRaw, source } = await getDataRaw();
  const bucket = dataRaw[type];
  if (!bucket) {
    throw new Error(`No prototype type "${type}" found in data.raw.`);
  }

  const locale = await getLocaleData().catch(() => null);
  const names = locale?.[type]?.names;
  const prototypes = Object.keys(bucket)
    .sort()
    .map((name) => ({ name, displayName: names?.[name] ?? null }));

  return { type, prototypes, source };
}

export interface SearchPrototypeOptions {
  /** "exact" (default) looks up the literal name; "substring" case-insensitively matches it anywhere in every prototype name across all types. */
  mode?: "exact" | "substring";
  /** Caps result count in "substring" mode. Default 200. Ignored in "exact" mode. */
  limit?: number;
}

export async function searchPrototype(
  name: string,
  options: SearchPrototypeOptions = {},
): Promise<{ source: DataRawResult["source"]; matches: { type: string; name: string }[]; truncated?: boolean }> {
  const { dataRaw, source } = await getDataRaw();
  const mode = options.mode ?? "exact";

  if (mode === "exact") {
    const matches: { type: string; name: string }[] = [];
    for (const [type, bucket] of Object.entries(dataRaw)) {
      if (name in bucket) matches.push({ type, name });
    }
    return { source, matches };
  }

  const limit = options.limit ?? 200;
  const needle = name.toLowerCase();
  const matches: { type: string; name: string }[] = [];
  let truncated = false;
  for (const [type, bucket] of Object.entries(dataRaw)) {
    if (matches.length >= limit) {
      truncated = true;
      break;
    }
    for (const candidateName of Object.keys(bucket)) {
      if (matches.length >= limit) {
        truncated = true;
        break;
      }
      if (candidateName.toLowerCase().includes(needle)) matches.push({ type, name: candidateName });
    }
  }
  return { source, matches, truncated };
}
