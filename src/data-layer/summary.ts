import { getDataRaw, getLocaleData } from "./index.js";
import { getCraftingCategoryIndex, getRecipeUnlockIndex } from "./indexes.js";
import type { DataRawResult, LocaleData } from "./types.js";

// Priority order for resolving display text: a recipe's name usually matches
// its main product's item name, so item wins first, falling back through
// the other prototype-type locale files for names that aren't items.
const LOCALE_LOOKUP_PRIORITY = ["item", "recipe", "entity", "tile", "technology", "fluid"];

function lookupLocaleText(locale: LocaleData | null, field: "names" | "descriptions", name: string): string | null {
  if (!locale) return null;
  for (const type of LOCALE_LOOKUP_PRIORITY) {
    const value = locale[type]?.[field]?.[name];
    if (value) return value;
  }
  return null;
}

interface RecipeIngredientOrProduct {
  type: string;
  name: string;
  amount: number;
}

interface RecipePrototypeShape {
  categories?: string[];
  category?: string;
  ingredients?: RecipeIngredientOrProduct[];
  results?: RecipeIngredientOrProduct[];
  energy_required?: number;
  enabled?: boolean;
}

export interface RecipeSummary {
  name: string;
  displayName: string | null;
  description: string | null;
  ingredients: RecipeIngredientOrProduct[];
  products: RecipeIngredientOrProduct[];
  craftingTimeSeconds: number;
  madeIn: { type: string; name: string; displayName: string | null }[];
  enabledByDefault: boolean;
  unlockedBy: string[];
  recyclingRecipe: string | null;
  /** Tiles this recipe's result can be placed on, if it produces a tile-placing item. Null if not applicable. */
  canBePlacedOn: string[] | null;
  source: DataRawResult["source"];
}

export interface SummarizeRecipeDeps {
  getDataRaw: typeof getDataRaw;
  getLocaleData: typeof getLocaleData;
}

const defaultDeps: SummarizeRecipeDeps = { getDataRaw, getLocaleData };

/**
 * Curated, Factoriopedia-style view of a recipe: description, ingredients/
 * products, crafting time, which buildings can make it, what unlocks it,
 * its recycling recipe, and (for tile-placing items) what it can be placed
 * on — cross-referenced from data.raw + locale data instead of requiring
 * the caller to do it by hand across several raw lookups.
 *
 * `deps` defaults to the real data layer; tests inject small fixtures
 * instead so this doesn't need a real Factorio install to verify the
 * cross-referencing logic itself.
 */
export async function summarizeRecipe(name: string, deps: SummarizeRecipeDeps = defaultDeps): Promise<RecipeSummary> {
  const { dataRaw, source } = await deps.getDataRaw();
  const recipe = dataRaw.recipe?.[name] as RecipePrototypeShape | undefined;
  if (!recipe) {
    throw new Error(`No recipe found named "${name}".`);
  }

  const locale = await deps.getLocaleData().catch(() => null);

  const craftingCategoryIndex = getCraftingCategoryIndex(dataRaw);
  const categories = recipe.categories ?? [recipe.category ?? "crafting"];
  const madeInRefs = new Map<string, { type: string; name: string }>();
  for (const category of categories) {
    for (const ref of craftingCategoryIndex.get(category) ?? []) {
      madeInRefs.set(`${ref.type}:${ref.name}`, ref);
    }
  }
  const madeIn = [...madeInRefs.values()].map((ref) => ({
    ...ref,
    displayName: lookupLocaleText(locale, "names", ref.name),
  }));

  const unlockedBy = getRecipeUnlockIndex(dataRaw).get(name) ?? [];

  const recyclingRecipeName = `${name}-recycling`;
  const recyclingRecipe = dataRaw.recipe?.[recyclingRecipeName] ? recyclingRecipeName : null;

  const primaryResultName = recipe.results?.[0]?.name ?? name;
  const item = dataRaw.item?.[primaryResultName] as
    | { place_as_tile?: { tile_condition?: string[] } }
    | undefined;
  const canBePlacedOn = item?.place_as_tile?.tile_condition ?? null;

  return {
    name,
    displayName: lookupLocaleText(locale, "names", name),
    description: lookupLocaleText(locale, "descriptions", name),
    ingredients: recipe.ingredients ?? [],
    products: recipe.results ?? [],
    craftingTimeSeconds: recipe.energy_required ?? 0.5,
    madeIn,
    enabledByDefault: recipe.enabled ?? true,
    unlockedBy,
    recyclingRecipe,
    canBePlacedOn,
    source,
  };
}
