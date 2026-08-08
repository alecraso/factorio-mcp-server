import type { DataRaw } from "./types.js";
import type { RecipePrototypeShape, TilePrototypeShape, ResourcePrototypeShape, ItemPrototypeShape } from "./prototype-types.js";

export interface CraftingMachineRef {
  type: string;
  name: string;
}

/**
 * Generic "category -> every prototype declaring it" scan, used for both
 * `crafting_categories` (assembling-machine/furnace/rocket-silo) and
 * `resource_categories` (mining-drill) — data.raw has no single unified
 * type for "machine that can process category X", so this scans every
 * prototype type rather than hardcoding which types count.
 */
function buildCategoryIndex(dataRaw: DataRaw, field: string): Map<string, CraftingMachineRef[]> {
  const index = new Map<string, CraftingMachineRef[]>();
  for (const [type, bucket] of Object.entries(dataRaw)) {
    for (const [name, proto] of Object.entries(bucket)) {
      const categories = (proto as Record<string, unknown>)[field];
      if (!Array.isArray(categories)) continue;
      for (const category of categories) {
        if (typeof category !== "string") continue;
        const list = index.get(category) ?? [];
        list.push({ type, name });
        index.set(category, list);
      }
    }
  }
  return index;
}

/**
 * category -> every prototype (of any type — assembling-machine, furnace,
 * rocket-silo, etc.) that declares `crafting_categories` including it.
 */
export function buildCraftingCategoryIndex(dataRaw: DataRaw): Map<string, CraftingMachineRef[]> {
  return buildCategoryIndex(dataRaw, "crafting_categories");
}

/** resource category (e.g. "basic-solid", "basic-fluid") -> every mining-drill declaring it. */
export function buildResourceCategoryIndex(dataRaw: DataRaw): Map<string, CraftingMachineRef[]> {
  return buildCategoryIndex(dataRaw, "resource_categories");
}

/**
 * fluid name -> every tile prototype whose `fluid` field names it — the
 * set of tiles an offshore pump (or any `pumping_speed` prototype) can draw
 * that fluid from. Confirmed via the real dump: water/lava/heavy-oil/
 * ammoniacal-solution tiles all set this field.
 */
export function buildTileFluidIndex(dataRaw: DataRaw): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [name, proto] of Object.entries(dataRaw.tile ?? {})) {
    const fluid = (proto as TilePrototypeShape).fluid;
    if (!fluid) continue;
    const list = index.get(fluid) ?? [];
    list.push(name);
    index.set(fluid, list);
  }
  return index;
}

/** Every prototype (of any type) with a `pumping_speed` field — candidates for pumping a tile fluid. */
export function buildPumpingCandidates(dataRaw: DataRaw): CraftingMachineRef[] {
  const candidates: CraftingMachineRef[] = [];
  for (const [type, bucket] of Object.entries(dataRaw)) {
    for (const [name, proto] of Object.entries(bucket)) {
      if (typeof (proto as Record<string, unknown>).pumping_speed === "number") {
        candidates.push({ type, name });
      }
    }
  }
  return candidates;
}

/**
 * "type:name" (of a mined result) -> every resource prototype name that
 * produces it. A resource's own prototype name doesn't always match what
 * it yields — fluorine-vent produces "fluorine", sulfuric-acid-geyser
 * produces "sulfuric-acid" — so this scans `minable.result`/`minable.results`
 * rather than assuming the resource is named the same as its output.
 */
export function buildResourceProducerIndex(dataRaw: DataRaw): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [resourceName, resource] of Object.entries(dataRaw.resource ?? {})) {
    const { minable } = resource as ResourcePrototypeShape;
    if (!minable) continue;
    const resultRefs = minable.results
      ? minable.results.map((r) => ({ type: r.type, name: r.name }))
      : minable.result
        ? [{ type: "item", name: minable.result }]
        : [];
    for (const { type, name } of resultRefs) {
      const key = `${type}:${name}`;
      const list = index.get(key) ?? [];
      list.push(resourceName);
      index.set(key, list);
    }
  }
  return index;
}

/**
 * "item:name" (of a spoil_result) -> every item prototype name that spoils
 * into it, e.g. "item:iron-ore" -> ["iron-bacteria"]. Spoilage is a
 * fixed-delay, 1:1 conversion with no machine or recipe behind it, so it's
 * indexed separately from buildIngredientProducerIndex rather than folded
 * into it — chain.ts offers it as its own producer `kind`. Items that spoil
 * away entirely (spoil_result absent) are excluded, same as
 * buildIngredientProducerIndex skipping non-array results.
 */
export function buildSpoilageProducerIndex(dataRaw: DataRaw): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [itemName, item] of Object.entries(dataRaw.item ?? {})) {
    const spoilResult = (item as ItemPrototypeShape).spoil_result;
    if (!spoilResult) continue;
    const key = `item:${spoilResult}`;
    const list = index.get(key) ?? [];
    list.push(itemName);
    index.set(key, list);
  }
  return index;
}

/**
 * "type:name" (of a recipe result) -> every recipe name that produces it,
 * excluding recycling recipes (categories includes "recycling") to sidestep
 * the cyclic-dependency complexity they'd otherwise introduce into a
 * full-chain resolver. Built by scanning every recipe's `results`, not by
 * name-matching — most fluids (and some items) are produced by a recipe
 * with a different name (fluoroketone-cold <- fluoroketone-cooling,
 * petroleum-gas <- four different recipes).
 */
export function buildIngredientProducerIndex(dataRaw: DataRaw): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [recipeName, recipe] of Object.entries(dataRaw.recipe ?? {})) {
    const { categories, results } = recipe as RecipePrototypeShape;
    if (categories?.includes("recycling")) continue;
    // A handful of internal recipes (e.g. "recipe-unknown") set `results: {}`
    // instead of an array — skip anything that isn't actually a list.
    if (!Array.isArray(results)) continue;
    for (const result of results) {
      const key = `${result.type}:${result.name}`;
      const list = index.get(key) ?? [];
      list.push(recipeName);
      index.set(key, list);
    }
  }
  return index;
}

/**
 * "type:name" (of a recipe result) -> every recycling-category recipe name
 * that produces it — the exact inverse of buildIngredientProducerIndex's
 * exclusion, kept as a separate index rather than a flag on the main one so
 * chain.ts can deliberately treat recycling as a last-resort producer only
 * (see calculate_production_chain's allowRecycling option, #47) rather than
 * folding it into the normal candidate pool and reopening the cyclic
 * complexity the exclusion above exists to sidestep.
 */
export function buildRecyclingProducerIndex(dataRaw: DataRaw): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [recipeName, recipe] of Object.entries(dataRaw.recipe ?? {})) {
    const { categories, results } = recipe as RecipePrototypeShape;
    if (!categories?.includes("recycling")) continue;
    if (!Array.isArray(results)) continue;
    for (const result of results) {
      const key = `${result.type}:${result.name}`;
      const list = index.get(key) ?? [];
      list.push(recipeName);
      index.set(key, list);
    }
  }
  return index;
}

/**
 * "type:name" (of an ingredient) -> every recipe name that consumes it.
 * Mirror of buildIngredientProducerIndex, with the same recycling exclusion
 * — a recycling recipe "consumes" the very item it recycles, which isn't a
 * useful answer to "what's built from X".
 */
export function buildIngredientConsumerIndex(dataRaw: DataRaw): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [recipeName, recipe] of Object.entries(dataRaw.recipe ?? {})) {
    const { categories, ingredients } = recipe as RecipePrototypeShape;
    if (categories?.includes("recycling")) continue;
    if (!Array.isArray(ingredients)) continue;
    for (const ingredient of ingredients) {
      const key = `${ingredient.type}:${ingredient.name}`;
      const list = index.get(key) ?? [];
      list.push(recipeName);
      index.set(key, list);
    }
  }
  return index;
}

/**
 * Crafting category -> every recipe name that uses it (via `categories`, or
 * singular `category` falling back to "crafting" — mirrors summarizeRecipe's
 * own fallback). Inverse of a recipe's own category list; combined with a
 * machine's `crafting_categories` this answers "what can I make in this
 * machine", which crafting-category-index alone (machine-indexed) doesn't.
 */
export function buildRecipesByCategoryIndex(dataRaw: DataRaw): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [recipeName, recipe] of Object.entries(dataRaw.recipe ?? {})) {
    const { categories, category } = recipe as RecipePrototypeShape;
    const cats = categories ?? [category ?? "crafting"];
    for (const cat of cats) {
      const list = index.get(cat) ?? [];
      list.push(recipeName);
      index.set(cat, list);
    }
  }
  return index;
}

/** recipe name -> technology names whose `effects` unlock it. */
export function buildRecipeUnlockIndex(dataRaw: DataRaw): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const technologies = dataRaw.technology ?? {};
  for (const [techName, tech] of Object.entries(technologies)) {
    const effects = (tech as { effects?: unknown }).effects;
    if (!Array.isArray(effects)) continue;
    for (const effect of effects as unknown[]) {
      if (
        effect &&
        typeof effect === "object" &&
        (effect as { type?: unknown }).type === "unlock-recipe" &&
        typeof (effect as { recipe?: unknown }).recipe === "string"
      ) {
        const recipeName = (effect as { recipe: string }).recipe;
        const list = index.get(recipeName) ?? [];
        list.push(techName);
        index.set(recipeName, list);
      }
    }
  }
  return index;
}

// Memoized per dataRaw instance (which itself only changes on
// invalidateDataRaw()) so repeated summary lookups in a session don't
// re-scan all ~250 prototype types every time.
const craftingCategoryIndexCache = new WeakMap<DataRaw, Map<string, CraftingMachineRef[]>>();
const recipeUnlockIndexCache = new WeakMap<DataRaw, Map<string, string[]>>();
const resourceCategoryIndexCache = new WeakMap<DataRaw, Map<string, CraftingMachineRef[]>>();
const tileFluidIndexCache = new WeakMap<DataRaw, Map<string, string[]>>();
const pumpingCandidatesCache = new WeakMap<DataRaw, CraftingMachineRef[]>();
const ingredientProducerIndexCache = new WeakMap<DataRaw, Map<string, string[]>>();
const recyclingProducerIndexCache = new WeakMap<DataRaw, Map<string, string[]>>();
const spoilageProducerIndexCache = new WeakMap<DataRaw, Map<string, string[]>>();
const resourceProducerIndexCache = new WeakMap<DataRaw, Map<string, string[]>>();
const ingredientConsumerIndexCache = new WeakMap<DataRaw, Map<string, string[]>>();
const recipesByCategoryIndexCache = new WeakMap<DataRaw, Map<string, string[]>>();

export function getCraftingCategoryIndex(dataRaw: DataRaw): Map<string, CraftingMachineRef[]> {
  let index = craftingCategoryIndexCache.get(dataRaw);
  if (!index) {
    index = buildCraftingCategoryIndex(dataRaw);
    craftingCategoryIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getRecipeUnlockIndex(dataRaw: DataRaw): Map<string, string[]> {
  let index = recipeUnlockIndexCache.get(dataRaw);
  if (!index) {
    index = buildRecipeUnlockIndex(dataRaw);
    recipeUnlockIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getResourceCategoryIndex(dataRaw: DataRaw): Map<string, CraftingMachineRef[]> {
  let index = resourceCategoryIndexCache.get(dataRaw);
  if (!index) {
    index = buildResourceCategoryIndex(dataRaw);
    resourceCategoryIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getTileFluidIndex(dataRaw: DataRaw): Map<string, string[]> {
  let index = tileFluidIndexCache.get(dataRaw);
  if (!index) {
    index = buildTileFluidIndex(dataRaw);
    tileFluidIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getPumpingCandidates(dataRaw: DataRaw): CraftingMachineRef[] {
  let candidates = pumpingCandidatesCache.get(dataRaw);
  if (!candidates) {
    candidates = buildPumpingCandidates(dataRaw);
    pumpingCandidatesCache.set(dataRaw, candidates);
  }
  return candidates;
}

export function getIngredientProducerIndex(dataRaw: DataRaw): Map<string, string[]> {
  let index = ingredientProducerIndexCache.get(dataRaw);
  if (!index) {
    index = buildIngredientProducerIndex(dataRaw);
    ingredientProducerIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getRecyclingProducerIndex(dataRaw: DataRaw): Map<string, string[]> {
  let index = recyclingProducerIndexCache.get(dataRaw);
  if (!index) {
    index = buildRecyclingProducerIndex(dataRaw);
    recyclingProducerIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getSpoilageProducerIndex(dataRaw: DataRaw): Map<string, string[]> {
  let index = spoilageProducerIndexCache.get(dataRaw);
  if (!index) {
    index = buildSpoilageProducerIndex(dataRaw);
    spoilageProducerIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getResourceProducerIndex(dataRaw: DataRaw): Map<string, string[]> {
  let index = resourceProducerIndexCache.get(dataRaw);
  if (!index) {
    index = buildResourceProducerIndex(dataRaw);
    resourceProducerIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getIngredientConsumerIndex(dataRaw: DataRaw): Map<string, string[]> {
  let index = ingredientConsumerIndexCache.get(dataRaw);
  if (!index) {
    index = buildIngredientConsumerIndex(dataRaw);
    ingredientConsumerIndexCache.set(dataRaw, index);
  }
  return index;
}

export function getRecipesByCategoryIndex(dataRaw: DataRaw): Map<string, string[]> {
  let index = recipesByCategoryIndexCache.get(dataRaw);
  if (!index) {
    index = buildRecipesByCategoryIndex(dataRaw);
    recipesByCategoryIndexCache.set(dataRaw, index);
  }
  return index;
}
