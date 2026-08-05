import type { DataRaw } from "./types.js";

export interface CraftingMachineRef {
  type: string;
  name: string;
}

/**
 * category -> every prototype (of any type — assembling-machine, furnace,
 * rocket-silo, etc.) that declares `crafting_categories` including it.
 * Scans every type generically rather than hardcoding which types count as
 * "crafting machines", since data.raw has no single unified type for that.
 */
export function buildCraftingCategoryIndex(dataRaw: DataRaw): Map<string, CraftingMachineRef[]> {
  const index = new Map<string, CraftingMachineRef[]>();
  for (const [type, bucket] of Object.entries(dataRaw)) {
    for (const [name, proto] of Object.entries(bucket)) {
      const categories = (proto as { crafting_categories?: unknown }).crafting_categories;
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
