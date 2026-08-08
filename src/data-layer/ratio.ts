import { getDataRaw, getLocaleData } from "./index.js";
import { listPlanetResources } from "./planets.js";
import { getCraftingCategoryIndex, getResourceProducerIndex, getIngredientProducerIndex, getTileFluidIndex } from "./indexes.js";
import type { DataRaw, DataRawResult, LocaleData } from "./types.js";
import type {
  RecipeIngredientOrProduct,
  RecipePrototypeShape,
  ModuleEffect,
  ModulePrototypeShape,
  CraftingMachinePrototypeShape,
  BeaconPrototypeShape,
} from "./prototype-types.js";

/**
 * Applies a productivity bonus to a result, respecting `ignored_by_productivity`
 * — the portion of a result's amount Factorio exempts from productivity (common
 * on secondary/byproduct results, e.g. a recipe's incidental fluid output).
 * Only the non-exempt portion gets multiplied; the exempt portion passes through.
 *
 * Then scales by `shared_probability`'s width when present (e.g. recycling
 * recipes like scrap-recycling, where a single shared roll picks at most one
 * of several results) — a final scalar multiply, so it composes independently
 * of the productivity math above regardless of which fields a given result
 * actually sets (no real recipe currently sets both).
 */
export function productivityAdjustedAmount(result: RecipeIngredientOrProduct, productivityBonus: number): number {
  const exempt = result.ignored_by_productivity ?? 0;
  const adjusted = (result.amount - exempt) * (1 + productivityBonus) + exempt;
  const probabilityWeight = result.shared_probability ? result.shared_probability.max - result.shared_probability.min : 1;
  return adjusted * probabilityWeight;
}

export interface CalculateRatioOptions {
  recipeName: string;
  targetRatePerSecond: number;
  /** Which result to target the rate against, for multi-result recipes. Defaults per resolveTargetResult(). */
  targetResultName?: string;
  machineName?: string;
  moduleNames?: string[];
  beaconCount?: number;
  beaconModuleName?: string;
  /**
   * When given, direct ingredients that are only sourceable as a raw
   * resource or tile-pumped fluid (no crafting recipe produces them at
   * all) are checked against list_planet_resources for this planet —
   * informational only, surfaced via `unavailableOnPlanet`. calculate_ratio
   * computes one specific recipe's machine math and never substitutes a
   * different producer for an ingredient (that's calculate_production_
   * chain's job, which does support planetName for real substitution); an
   * ingredient that also has a recipe producer is never flagged here even
   * if its raw-resource form isn't available on this planet, since that
   * form was never assumed in the first place.
   */
  planetName?: string;
}

export interface RatioResult {
  recipe: string;
  /** The result name the rate was actually computed against — check this for multi-result recipes. */
  targetResult: string;
  targetRatePerSecond: number;
  machine: { type: string; name: string; displayName: string | null; craftingSpeed: number; autoSelected: boolean };
  modules: string[];
  beacon: { count: number; module: string } | null;
  effects: { speed: number; productivity: number; consumption: number; pollution: number };
  craftCycleTimeSeconds: number;
  outputPerCycle: number;
  ratePerMachine: number;
  machinesNeededExact: number;
  machinesNeeded: number;
  ingredientRatesPerSecond: RecipeIngredientOrProduct[];
  byproductRatesPerSecond: RecipeIngredientOrProduct[];
  powerUsageKw: number | null;
  /** Set only when planetName was given: direct ingredients whose only producer in data.raw is a raw resource/tile-pumped fluid that doesn't autoplace on this planet. */
  unavailableOnPlanet?: { type: string; name: string; reason: string }[];
  source: DataRawResult["source"];
}

export interface CalculateRatioDeps {
  getDataRaw: typeof getDataRaw;
  getLocaleData: typeof getLocaleData;
  listPlanetResources: typeof listPlanetResources;
}

const defaultDeps: CalculateRatioDeps = { getDataRaw, getLocaleData, listPlanetResources };

/**
 * Checks a recipe's direct ingredients against a planet's actual resources
 * — only for ingredients with no crafting-recipe producer at all (a raw
 * resource or tile-pumped fluid is their *only* possible source in data.raw)
 * and that source doesn't autoplace on this planet. Mirrors the same
 * priority calculate_production_chain's resolveProducer already uses
 * (recipe producer beats mining/pumping when both exist), so the two tools
 * agree on what counts as "genuinely resource-locked."
 */
async function findUnavailableOnPlanet(
  dataRaw: DataRaw,
  ingredients: RecipeIngredientOrProduct[],
  planetName: string,
  deps: CalculateRatioDeps,
): Promise<{ type: string; name: string; reason: string }[]> {
  const planetResources = await deps.listPlanetResources(planetName);
  const planetResourceNames = new Set([
    ...planetResources.resources.map((r) => r.name),
    ...planetResources.otherMinableEntities.map((e) => e.name),
  ]);
  const planetPumpableFluids = new Set(planetResources.pumpableTileFluids);

  const unavailable: { type: string; name: string; reason: string }[] = [];
  for (const ing of ingredients) {
    const key = `${ing.type}:${ing.name}`;
    if (getIngredientProducerIndex(dataRaw).get(key)?.length) continue; // has a recipe producer — not resource-locked

    const resourceNames = getResourceProducerIndex(dataRaw).get(key) ?? [];
    if (resourceNames.length > 0 && !resourceNames.some((n) => planetResourceNames.has(n))) {
      unavailable.push({
        type: ing.type,
        name: ing.name,
        reason: `Minable via [${resourceNames.join(", ")}], but none of those autoplace on ${planetName}.`,
      });
      continue;
    }

    if (ing.type === "fluid") {
      const tiles = getTileFluidIndex(dataRaw).get(ing.name) ?? [];
      if (tiles.length > 0 && !planetPumpableFluids.has(ing.name)) {
        unavailable.push({
          type: ing.type,
          name: ing.name,
          reason: `Pumpable from tiles [${tiles.join(", ")}], but those don't autoplace on ${planetName}.`,
        });
      }
    }
  }
  return unavailable;
}

export function lookupName(locale: LocaleData | null, name: string): string | null {
  if (!locale) return null;
  for (const type of ["item", "recipe", "entity", "tile", "technology", "fluid"]) {
    const value = locale[type]?.names?.[name];
    if (value) return value;
  }
  return null;
}

function parseEnergyUsageKw(energyUsage: string | undefined): number | null {
  if (!energyUsage) return null;
  const match = /^([\d.]+)\s*([kMG]?)W$/.exec(energyUsage.trim());
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  const scale = { "": 1e-3, k: 1, M: 1e3, G: 1e6 }[match[2]] ?? 1e-3;
  return value * scale;
}

function sumEffects(sources: (ModuleEffect | undefined)[]): { speed: number; productivity: number; consumption: number; pollution: number } {
  const total = { speed: 0, productivity: 0, consumption: 0, pollution: 0 };
  for (const effect of sources) {
    if (!effect) continue;
    total.speed += effect.speed ?? 0;
    total.productivity += effect.productivity ?? 0;
    total.consumption += effect.consumption ?? 0;
    total.pollution += effect.pollution ?? 0;
  }
  return total;
}

export function pickMachine(
  dataRaw: DataRaw,
  categories: string[],
): { type: string; name: string; prototype: CraftingMachinePrototypeShape } {
  const index = getCraftingCategoryIndex(dataRaw);
  const candidates = new Map<string, { type: string; name: string }>();
  for (const category of categories) {
    for (const ref of index.get(category) ?? []) {
      candidates.set(`${ref.type}:${ref.name}`, ref);
    }
  }
  if (candidates.size === 0) {
    throw new Error(`No crafting machine found for categories [${categories.join(", ")}].`);
  }

  let best: { type: string; name: string; prototype: CraftingMachinePrototypeShape } | null = null;
  for (const { type, name } of candidates.values()) {
    const prototype = dataRaw[type]?.[name] as CraftingMachinePrototypeShape | undefined;
    const speed = prototype?.crafting_speed ?? 0;
    if (!best || speed > (best.prototype.crafting_speed ?? 0)) {
      best = { type, name, prototype: prototype ?? {} };
    }
  }
  return best!;
}

/** True when a machine's `surface_conditions` pin gravity to exactly 0 — the space-platform-only marker (e.g. the crusher); planets always have nonzero gravity. */
function requiresZeroGravity(machine: CraftingMachinePrototypeShape): boolean {
  return (machine.surface_conditions ?? []).some((c) => c.property === "gravity" && c.min === 0 && c.max === 0);
}

/**
 * False only when *every* machine capable of at least one of `categories`
 * requires zero gravity (e.g. "crushing", craftable only in the crusher) —
 * i.e. the recipe can only ever run on a space platform, never a planet
 * surface. A recipe with no known machine at all (candidates.size === 0) is
 * treated as compatible rather than filtered out here — that's a data/
 * config error for pickMachine to surface when the recipe is actually
 * chosen, not something this planet check should silently mask.
 */
export function isRecipePlanetCompatible(dataRaw: DataRaw, categories: string[]): boolean {
  const index = getCraftingCategoryIndex(dataRaw);
  const candidates = new Map<string, { type: string; name: string }>();
  for (const category of categories) {
    for (const ref of index.get(category) ?? []) {
      candidates.set(`${ref.type}:${ref.name}`, ref);
    }
  }
  if (candidates.size === 0) return true;
  for (const { type, name } of candidates.values()) {
    const prototype = dataRaw[type]?.[name] as CraftingMachinePrototypeShape | undefined;
    if (!prototype || !requiresZeroGravity(prototype)) return true;
  }
  return false;
}

function findMachineByName(
  dataRaw: DataRaw,
  categories: string[],
  machineName: string,
): { type: string; name: string; prototype: CraftingMachinePrototypeShape } {
  const index = getCraftingCategoryIndex(dataRaw);
  for (const category of categories) {
    const match = (index.get(category) ?? []).find((ref) => ref.name === machineName);
    if (match) {
      return { ...match, prototype: dataRaw[match.type]?.[match.name] as CraftingMachinePrototypeShape };
    }
  }
  throw new Error(
    `"${machineName}" cannot craft a recipe in categories [${categories.join(", ")}] — check its crafting_categories.`,
  );
}

/**
 * Which result a target rate applies to, for recipes with more than one
 * result. Resolution order: an explicit `targetResultName` from the caller
 * → the recipe's own `main_product` (when set and non-empty — it's `''` on
 * some multi-result recipes like kovarex-enrichment-process, where the game
 * itself doesn't consider either result "the" product) → a result literally
 * named the same as the recipe → the first listed result, as a last resort.
 */
export function resolveTargetResult(
  results: RecipeIngredientOrProduct[],
  recipe: RecipePrototypeShape,
  recipeName: string,
  targetResultName: string | undefined,
): RecipeIngredientOrProduct {
  if (targetResultName) {
    const match = results.find((r) => r.name === targetResultName);
    if (!match) {
      throw new Error(`Recipe "${recipeName}" has no result named "${targetResultName}".`);
    }
    return match;
  }
  if (recipe.main_product) {
    const match = results.find((r) => r.name === recipe.main_product);
    if (match) return match;
  }
  const sameNameResult = results.find((r) => r.name === recipeName);
  if (sameNameResult) return sameNameResult;
  const first = results[0];
  if (!first) {
    throw new Error(`Recipe "${recipeName}" has no results to target a rate for.`);
  }
  return first;
}

function validateModules(
  moduleNames: string[],
  dataRaw: DataRaw,
  machine: CraftingMachinePrototypeShape,
  machineLabel: string,
): ModulePrototypeShape[] {
  if (machine.module_slots !== undefined && moduleNames.length > machine.module_slots) {
    throw new Error(`${machineLabel} has ${machine.module_slots} module slot(s); ${moduleNames.length} requested.`);
  }
  return moduleNames.map((name) => {
    const prototype = dataRaw.module?.[name] as ModulePrototypeShape | undefined;
    if (!prototype) {
      throw new Error(`No module found named "${name}".`);
    }
    if (machine.allowed_effects && prototype.effect) {
      for (const [effectType, value] of Object.entries(prototype.effect)) {
        if (value && !machine.allowed_effects.includes(effectType)) {
          throw new Error(`${machineLabel} doesn't allow the "${effectType}" effect used by module "${name}".`);
        }
      }
    }
    return prototype;
  });
}

/**
 * Single-recipe production ratio: machines needed, per-machine rate, and
 * ingredient/byproduct consumption rates for a target output rate.
 *
 * Module/base-machine/beacon effects are additively summed per Factorio's
 * own stacking rule, then applied: productivity increases output per craft
 * cycle "for free" (no extra ingredient cost), speed shortens cycle time,
 * consumption/pollution scale power draw. Beacon contribution uses the
 * real per-machine-count `profile` array from the beacon prototype rather
 * than the `1.5×√n` approximation, since profile captures Wube's exact
 * rounding — see beacon.ts research notes / Ticket 6.
 *
 * For multi-result recipes, the target rate applies to whichever result
 * resolves per resolveTargetResult() unless `targetResultName` says
 * otherwise — check `targetResult` on the returned RatioResult.
 *
 * Deliberately single-recipe (not a full recursive chain) and
 * normal-quality only for v1 — see Ticket 6 for what a follow-up would add.
 */
export async function calculateRatio(
  options: CalculateRatioOptions,
  deps: CalculateRatioDeps = defaultDeps,
): Promise<RatioResult> {
  const { dataRaw, source } = await deps.getDataRaw();
  const locale = await deps.getLocaleData().catch(() => null);

  const recipe = dataRaw.recipe?.[options.recipeName] as RecipePrototypeShape | undefined;
  if (!recipe) {
    throw new Error(`No recipe found named "${options.recipeName}".`);
  }
  const categories = recipe.categories ?? [recipe.category ?? "crafting"];

  const { type: machineType, name: machineName, prototype: machine } = options.machineName
    ? findMachineByName(dataRaw, categories, options.machineName)
    : pickMachine(dataRaw, categories);
  const machineLabel = `"${machineName}"`;
  const craftingSpeed = machine.crafting_speed ?? 1;

  const moduleNames = options.moduleNames ?? [];
  const modules = validateModules(moduleNames, dataRaw, machine, machineLabel);

  let beacon: { count: number; module: string } | null = null;
  let beaconEffectContribution: ModuleEffect | undefined;
  if (options.beaconCount && options.beaconCount > 0) {
    if (!options.beaconModuleName) {
      throw new Error("beaconModuleName is required when beaconCount > 0.");
    }
    const beaconModule = dataRaw.module?.[options.beaconModuleName] as ModulePrototypeShape | undefined;
    if (!beaconModule) {
      throw new Error(`No module found named "${options.beaconModuleName}".`);
    }
    const beaconProto = dataRaw.beacon?.beacon as BeaconPrototypeShape | undefined;
    if (!beaconProto?.profile || beaconProto.distribution_effectivity === undefined) {
      throw new Error("No beacon prototype with distribution_effectivity/profile data found.");
    }
    const n = options.beaconCount;
    const perBeaconFraction = beaconProto.profile[Math.min(n, beaconProto.profile.length) - 1];
    const totalMultiplier = beaconProto.distribution_effectivity * n * perBeaconFraction;
    beaconEffectContribution = Object.fromEntries(
      Object.entries(beaconModule.effect ?? {}).map(([k, v]) => [k, (v ?? 0) * totalMultiplier]),
    ) as ModuleEffect;
    beacon = { count: n, module: options.beaconModuleName };
  }

  const effects = sumEffects([
    machine.effect_receiver?.base_effect,
    ...modules.map((m) => m.effect),
    beaconEffectContribution,
  ]);

  const baseEnergyRequired = recipe.energy_required ?? 0.5;
  const craftCycleTimeSeconds = baseEnergyRequired / (craftingSpeed * Math.max(1 + effects.speed, 0.01));

  const results = recipe.results ?? [];
  const primaryResult = resolveTargetResult(results, recipe, options.recipeName, options.targetResultName);
  const outputPerCycle = productivityAdjustedAmount(primaryResult, effects.productivity);
  const ratePerMachine = outputPerCycle / craftCycleTimeSeconds;

  const machinesNeededExact = options.targetRatePerSecond / ratePerMachine;
  const machinesNeeded = Math.ceil(machinesNeededExact);
  const cyclesPerSecond = machinesNeededExact / craftCycleTimeSeconds;

  const ingredientRatesPerSecond = (recipe.ingredients ?? []).map((ing) => ({
    ...ing,
    amount: ing.amount * cyclesPerSecond,
  }));
  const byproductRatesPerSecond = results
    .filter((r) => r !== primaryResult)
    .map((r) => ({ ...r, amount: productivityAdjustedAmount(r, effects.productivity) * cyclesPerSecond }));

  const perMachineKw = parseEnergyUsageKw(machine.energy_usage);
  const powerUsageKw = perMachineKw === null ? null : perMachineKw * (1 + effects.consumption) * machinesNeeded;

  const unavailableOnPlanet = options.planetName
    ? await findUnavailableOnPlanet(dataRaw, recipe.ingredients ?? [], options.planetName, deps)
    : undefined;

  return {
    recipe: options.recipeName,
    targetResult: primaryResult.name,
    targetRatePerSecond: options.targetRatePerSecond,
    machine: {
      type: machineType,
      name: machineName,
      displayName: lookupName(locale, machineName),
      craftingSpeed,
      autoSelected: !options.machineName,
    },
    modules: moduleNames,
    beacon,
    effects,
    craftCycleTimeSeconds,
    outputPerCycle,
    ratePerMachine,
    machinesNeededExact,
    machinesNeeded,
    ingredientRatesPerSecond,
    byproductRatesPerSecond,
    powerUsageKw,
    unavailableOnPlanet: unavailableOnPlanet && unavailableOnPlanet.length > 0 ? unavailableOnPlanet : undefined,
    source,
  };
}
