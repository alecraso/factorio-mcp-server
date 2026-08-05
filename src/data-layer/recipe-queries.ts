import { getDataRaw, getLocaleData } from "./index.js";
import { getIngredientConsumerIndex, getRecipesByCategoryIndex } from "./indexes.js";
import { lookupLocaleText } from "./summary.js";
import type { DataRawResult } from "./types.js";
import type { CraftingMachinePrototypeShape } from "./prototype-types.js";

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
