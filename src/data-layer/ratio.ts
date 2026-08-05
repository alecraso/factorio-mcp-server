import { getDataRaw, getLocaleData } from "./index.js";
import { getCraftingCategoryIndex } from "./indexes.js";
import type { DataRaw, DataRawResult, LocaleData } from "./types.js";

interface RecipeIngredientOrProduct {
  type: string;
  name: string;
  amount: number;
  /** Portion of `amount` exempt from productivity scaling (e.g. incidental fluid byproducts). */
  ignored_by_productivity?: number;
}

/**
 * Applies a productivity bonus to a result, respecting `ignored_by_productivity`
 * — the portion of a result's amount Factorio exempts from productivity (common
 * on secondary/byproduct results, e.g. a recipe's incidental fluid output).
 * Only the non-exempt portion gets multiplied; the exempt portion passes through.
 */
function productivityAdjustedAmount(result: RecipeIngredientOrProduct, productivityBonus: number): number {
  const exempt = result.ignored_by_productivity ?? 0;
  return (result.amount - exempt) * (1 + productivityBonus) + exempt;
}

interface RecipePrototypeShape {
  categories?: string[];
  category?: string;
  ingredients?: RecipeIngredientOrProduct[];
  results?: RecipeIngredientOrProduct[];
  energy_required?: number;
}

interface ModuleEffect {
  speed?: number;
  productivity?: number;
  consumption?: number;
  pollution?: number;
  quality?: number;
}

interface ModulePrototypeShape {
  effect?: ModuleEffect;
}

interface CraftingMachinePrototypeShape {
  crafting_speed?: number;
  module_slots?: number;
  allowed_effects?: string[];
  energy_usage?: string;
  effect_receiver?: { base_effect?: ModuleEffect };
}

interface BeaconPrototypeShape {
  distribution_effectivity?: number;
  profile?: number[];
  allowed_effects?: string[];
}

export interface CalculateRatioOptions {
  recipeName: string;
  targetRatePerSecond: number;
  machineName?: string;
  moduleNames?: string[];
  beaconCount?: number;
  beaconModuleName?: string;
}

export interface RatioResult {
  recipe: string;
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
  source: DataRawResult["source"];
}

export interface CalculateRatioDeps {
  getDataRaw: typeof getDataRaw;
  getLocaleData: typeof getLocaleData;
}

const defaultDeps: CalculateRatioDeps = { getDataRaw, getLocaleData };

function lookupName(locale: LocaleData | null, name: string): string | null {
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

function pickMachine(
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
  const primaryResult = results.find((r) => r.name === options.recipeName) ?? results[0];
  if (!primaryResult) {
    throw new Error(`Recipe "${options.recipeName}" has no results to target a rate for.`);
  }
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

  return {
    recipe: options.recipeName,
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
    source,
  };
}
