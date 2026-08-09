import { getDataRaw, getLocaleData } from "./index.js";
import { lookupLocaleText } from "./summary.js";
import type { DataRaw, DataRawResult, LocaleData } from "./types.js";
import type { PlanetPrototypeShape, ResourcePrototypeShape } from "./prototype-types.js";

export interface PlanetQueryDeps {
  getDataRaw: typeof getDataRaw;
  getLocaleData: typeof getLocaleData;
}

const defaultDeps: PlanetQueryDeps = { getDataRaw, getLocaleData };

export interface MinableSummary {
  miningTimeSeconds?: number;
  results: { type: string; name: string; amount?: number }[];
  requiredFluid?: string;
}

export interface PlanetResourceEntry {
  name: string;
  displayName: string | null;
  minable: MinableSummary;
}

export interface PlanetMinableEntity {
  name: string;
  displayName: string | null;
  /** data.raw type this entity actually lives under (e.g. "simple-entity" for Vulcanus's volcanic rocks) — not "resource". */
  type: string;
  minable: MinableSummary;
}

export interface PlanetResources {
  /** `resource`-type prototypes that autoplace on this planet — the conventional mining-drill-on-a-patch case. */
  resources: PlanetResourceEntry[];
  /**
   * Other autoplaced entities with a `minable` field but not data.raw type
   * "resource" — decorative/landscaping entities like Gleba's stromatolites
   * or Vulcanus's volcanic rocks, not ordinary ore patches. Never
   * mining-drill-automatable: a mining-drill's `resource_categories` can
   * only ever match a `resource`-type prototype's `category`, a field these
   * entities structurally don't have, regardless of what they yield when
   * mined. Not modeled as a producer by `calculate_production_chain` —
   * informational only (e.g. a one-off hand-mined starting boost), never a
   * genuine alternative to that entity's real recipe/spoilage/mining
   * producer for planning an automated build.
   */
  otherMinableEntities: PlanetMinableEntity[];
  /** Fluids pumpable from this planet's tiles (via any `pumping_speed` prototype), derived from which tiles actually autoplace here. */
  pumpableTileFluids: string[];
}

export interface PlanetResourcesResult extends PlanetResources {
  planet: string;
  source: DataRawResult["source"];
}

export interface AllPlanetResourcesResult {
  planets: (PlanetResources & { planet: string })[];
  source: DataRawResult["source"];
}

interface MinableField {
  mining_time?: number;
  result?: string;
  amount?: number;
  results?: { type: string; name: string; amount?: number }[];
  required_fluid?: string;
}

function summarizeMinable(minable: MinableField, fallbackType = "item"): MinableSummary {
  const results = minable.results
    ? minable.results.map((r) => ({ type: r.type, name: r.name, amount: r.amount }))
    : minable.result
      ? [{ type: fallbackType, name: minable.result, amount: minable.amount }]
      : [];
  return { miningTimeSeconds: minable.mining_time, results, requiredFluid: minable.required_fluid };
}

/** Scans every data.raw type for a prototype with this name that has a `minable` field, regardless of type. */
function findMinableByName(dataRaw: DataRaw, name: string): { type: string; minable: MinableField } | null {
  for (const [type, bucket] of Object.entries(dataRaw)) {
    const proto = bucket[name] as { minable?: MinableField } | undefined;
    if (proto?.minable) return { type, minable: proto.minable };
  }
  return null;
}

function computePlanetResources(dataRaw: DataRaw, locale: LocaleData | null, planet: PlanetPrototypeShape): PlanetResources {
  const autoplace = planet.map_gen_settings?.autoplace_settings;
  const entityNames = Object.keys(autoplace?.entity?.settings ?? {});

  const resources: PlanetResourceEntry[] = [];
  const otherMinableEntities: PlanetMinableEntity[] = [];
  for (const name of entityNames) {
    const resourceProto = dataRaw.resource?.[name] as ResourcePrototypeShape | undefined;
    if (resourceProto?.minable) {
      resources.push({
        name,
        displayName: lookupLocaleText(locale, "names", name),
        minable: summarizeMinable(resourceProto.minable),
      });
      continue;
    }
    const found = findMinableByName(dataRaw, name);
    if (found) {
      otherMinableEntities.push({
        name,
        displayName: lookupLocaleText(locale, "names", name),
        type: found.type,
        minable: summarizeMinable(found.minable),
      });
    }
  }

  const tileNames = Object.keys(autoplace?.tile?.settings ?? {});
  const pumpableTileFluids = [
    ...new Set(
      tileNames
        .map((tileName) => (dataRaw.tile?.[tileName] as { fluid?: string } | undefined)?.fluid)
        .filter((fluid): fluid is string => Boolean(fluid)),
    ),
  ];

  return { resources, otherMinableEntities, pumpableTileFluids };
}

/**
 * What's actually minable/pumpable on a given planet — cross-references the
 * planet's map-gen autoplace lists (which entities/tiles actually spawn
 * there) against data.raw's resource/minable/tile-fluid prototypes, instead
 * of requiring the caller to infer availability from a `resource` or
 * `recipe` existing in the data at all (it existing doesn't mean it spawns
 * on this planet — e.g. iron-ore/crude-oil exist in data.raw but don't spawn
 * on Vulcanus). calculate_production_chain's own `planetName` option already
 * does this filtering internally (see resolveProducer in chain.ts) — this is
 * for inspecting/comparing planets directly, or for building an explicit
 * `recipeSelections` override when the default auto-selection isn't the one
 * you want, not a required manual pre-step before every chain calculation.
 */
export async function listPlanetResources(
  planetName: string,
  deps: PlanetQueryDeps = defaultDeps,
): Promise<PlanetResourcesResult> {
  const { dataRaw, source } = await deps.getDataRaw();
  const planet = dataRaw.planet?.[planetName] as PlanetPrototypeShape | undefined;
  if (!planet) {
    throw new Error(`No planet found named "${planetName}".`);
  }
  const locale = await deps.getLocaleData().catch(() => null);
  return { planet: planetName, ...computePlanetResources(dataRaw, locale, planet), source };
}

/** Same as listPlanetResources, for every planet in data.raw at once — backs the "planets" MCP resource. */
export async function listAllPlanetResources(deps: PlanetQueryDeps = defaultDeps): Promise<AllPlanetResourcesResult> {
  const { dataRaw, source } = await deps.getDataRaw();
  const locale = await deps.getLocaleData().catch(() => null);
  const planets = Object.entries(dataRaw.planet ?? {}).map(([planetName, planet]) => ({
    planet: planetName,
    ...computePlanetResources(dataRaw, locale, planet as PlanetPrototypeShape),
  }));
  return { planets, source };
}
