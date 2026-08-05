// Shared, partial typings for the data.raw prototype fields this server
// actually reads. Not a full schema of every field — most of data.raw per
// prototype is graphics/sound noise, deliberately left untyped (`unknown`
// data.raw entries are cast to these shapes at the point of use).

export interface RecipeIngredientOrProduct {
  type: string;
  name: string;
  amount: number;
  /** Portion of `amount` exempt from productivity scaling (e.g. incidental fluid byproducts). */
  ignored_by_productivity?: number;
}

export interface RecipePrototypeShape {
  categories?: string[];
  category?: string;
  ingredients?: RecipeIngredientOrProduct[];
  results?: RecipeIngredientOrProduct[];
  /** Disambiguates the primary result on multi-result recipes. Rare (~2% of recipes); can be `""` even when meaningful. */
  main_product?: string;
  energy_required?: number;
  enabled?: boolean;
}

export interface ModuleEffect {
  speed?: number;
  productivity?: number;
  consumption?: number;
  pollution?: number;
  quality?: number;
}

export interface ModulePrototypeShape {
  effect?: ModuleEffect;
}

export interface CraftingMachinePrototypeShape {
  crafting_speed?: number;
  crafting_categories?: string[];
  module_slots?: number;
  allowed_effects?: string[];
  energy_usage?: string;
  effect_receiver?: { base_effect?: ModuleEffect };
}

export interface BeaconPrototypeShape {
  distribution_effectivity?: number;
  profile?: number[];
  allowed_effects?: string[];
}

/** A single-item mining result, e.g. an ore. */
export interface MinableResult {
  name: string;
  amount?: number;
}

export interface ResourcePrototypeShape {
  category?: string;
  minable?: {
    mining_time?: number;
    /** Single-result shape, e.g. ore. Mutually exclusive with `results`. */
    result?: string;
    amount?: number;
    /** Multi-result shape, e.g. fluid vents/geysers (crude-oil, fluorine-vent, lithium-brine, sulfuric-acid-geyser). */
    results?: MinableResult[];
  };
}

export interface MiningDrillPrototypeShape {
  resource_categories?: string[];
  mining_speed?: number;
}
