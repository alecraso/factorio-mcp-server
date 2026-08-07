import { getDataRaw, getLocaleData } from "./index.js";
import { getIngredientConsumerIndex, getRecipesByCategoryIndex } from "./indexes.js";
import { lookupLocaleText } from "./summary.js";
import type { DataRawResult } from "./types.js";
import type { CraftingMachinePrototypeShape, ItemPrototypeShape } from "./prototype-types.js";

export interface RecipeRef {
  name: string;
  displayName: string | null;
}

export interface RecipeQueryDeps {
  getDataRaw: typeof getDataRaw;
  getLocaleData: typeof getLocaleData;
}

const defaultDeps: RecipeQueryDeps = { getDataRaw, getLocaleData };

export interface ListRecipesConsumingResult {
  type: string;
  name: string;
  recipes: RecipeRef[];
  source: DataRawResult["source"];
}

/**
 * Every recipe that consumes the given ingredient (item or fluid) — the
 * "what's this used for" mirror of the producer indexes calculate_production_chain
 * uses internally. Recycling recipes are excluded, matching the producer-index
 * convention (buildIngredientProducerIndex): "what recycles into X" is a
 * different question than "what's built from X".
 */
export async function listRecipesConsuming(
  type: string,
  name: string,
  deps: RecipeQueryDeps = defaultDeps,
): Promise<ListRecipesConsumingResult> {
  const { dataRaw, source } = await deps.getDataRaw();
  const locale = await deps.getLocaleData().catch(() => null);
  const recipeNames = getIngredientConsumerIndex(dataRaw).get(`${type}:${name}`) ?? [];
  return {
    type,
    name,
    recipes: recipeNames.map((recipeName) => ({
      name: recipeName,
      displayName: lookupLocaleText(locale, "names", recipeName),
    })),
    source,
  };
}

export interface SpoilageChainRef {
  itemName: string;
  itemDisplayName: string | null;
  spoilTicks: number;
  spoilResult: string;
  spoilResultDisplayName: string | null;
}

export interface ListSpoilageChainsResult {
  chains: SpoilageChainRef[];
  source: DataRawResult["source"];
}

/**
 * Every item prototype that spoils into another item — the "what spoils
 * into what" mirror of listRecipesConsuming, and the same data
 * calculate_production_chain's spoilage producer candidates draw from
 * (buildSpoilageProducerIndex). Items that spoil away entirely rather than
 * into another item (spoil_result absent — biter-egg/pentapod-egg use
 * spoil_to_trigger_result instead) are excluded, since they aren't a
 * producer path for anything.
 */
export async function listSpoilageChains(deps: RecipeQueryDeps = defaultDeps): Promise<ListSpoilageChainsResult> {
  const { dataRaw, source } = await deps.getDataRaw();
  const locale = await deps.getLocaleData().catch(() => null);
  const chains: SpoilageChainRef[] = [];
  for (const [itemName, item] of Object.entries(dataRaw.item ?? {})) {
    const { spoil_ticks: spoilTicks, spoil_result: spoilResult } = item as ItemPrototypeShape;
    if (!spoilResult || spoilTicks === undefined) continue;
    chains.push({
      itemName,
      itemDisplayName: lookupLocaleText(locale, "names", itemName),
      spoilTicks,
      spoilResult,
      spoilResultDisplayName: lookupLocaleText(locale, "names", spoilResult),
    });
  }
  chains.sort((a, b) => a.itemName.localeCompare(b.itemName));
  return { chains, source };
}

export interface ListRecipesMadeInResult {
  machineType: string;
  machineName: string;
  craftingCategories: string[];
  recipes: RecipeRef[];
  source: DataRawResult["source"];
}

/**
 * Every recipe craftable in a given machine, resolved via its
 * `crafting_categories` against every recipe declaring one of those
 * categories (or falling back to "crafting", matching summarizeRecipe's own
 * default). Throws for a prototype that isn't a crafting machine at all
 * (no crafting_categories field) rather than silently returning nothing.
 */
export async function listRecipesMadeIn(
  machineType: string,
  machineName: string,
  deps: RecipeQueryDeps = defaultDeps,
): Promise<ListRecipesMadeInResult> {
  const { dataRaw, source } = await deps.getDataRaw();
  const machine = dataRaw[machineType]?.[machineName] as CraftingMachinePrototypeShape | undefined;
  if (!machine) {
    throw new Error(`No prototype found for type "${machineType}", name "${machineName}".`);
  }
  const craftingCategories = machine.crafting_categories ?? [];
  if (craftingCategories.length === 0) {
    throw new Error(
      `Prototype "${machineType}:${machineName}" has no crafting_categories — it isn't a crafting machine.`,
    );
  }

  const locale = await deps.getLocaleData().catch(() => null);
  const categoryIndex = getRecipesByCategoryIndex(dataRaw);
  const recipeNames = new Set<string>();
  for (const category of craftingCategories) {
    for (const recipeName of categoryIndex.get(category) ?? []) recipeNames.add(recipeName);
  }

  return {
    machineType,
    machineName,
    craftingCategories,
    recipes: [...recipeNames]
      .sort()
      .map((recipeName) => ({ name: recipeName, displayName: lookupLocaleText(locale, "names", recipeName) })),
    source,
  };
}
