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
  /**
   * A single shared roll (0..1) picks at most one result among the group
   * sharing this field — e.g. scrap-recycling's dozen results each claim a
   * non-overlapping [min, max) slice, and the slices don't have to cover the
   * full range (scrap-recycling's sum to 0.6, i.e. a craft produces nothing
   * 40% of the time). Expected yield per craft = amount * (max - min).
   * Distinct from plain `probability` (an independent per-result roll) —
   * unused in the current vendored data, not modeled here.
   */
  shared_probability?: { min: number; max: number };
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
  /** `"fill-barrel"`/`"empty-barrel"` mark the base game's barrel-logistics recipes (e.g. empty-crude-oil-barrel) — never a genuine producer, see isBarrelLogisticsRecipe in chain.ts. */
  subgroup?: string;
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

export interface SurfaceCondition {
  property: string;
  min?: number;
  max?: number;
}

export interface CraftingMachinePrototypeShape {
  crafting_speed?: number;
  crafting_categories?: string[];
  module_slots?: number;
  allowed_effects?: string[];
  energy_usage?: string;
  effect_receiver?: { base_effect?: ModuleEffect };
  /** e.g. the crusher's `[{property: "gravity", min: 0, max: 0}]` — zero-gravity-only, i.e. space-platform-only; planets have nonzero gravity. */
  surface_conditions?: SurfaceCondition[];
}

export interface BeaconPrototypeShape {
  distribution_effectivity?: number;
  profile?: number[];
  allowed_effects?: string[];
}

/** A single-item mining result, e.g. an ore. */
export interface MinableResult {
  type: string;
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
    /** Extra fluid an ore consumes to mine, e.g. uranium-ore + sulfuric-acid. */
    required_fluid?: string;
    fluid_amount?: number;
  };
}

export interface MiningDrillPrototypeShape {
  resource_categories?: string[];
  mining_speed?: number;
}

/**
 * Tiles carry a `fluid` field naming what an offshore pump draws from them
 * — confirmed via the real dump (water/lava/heavy-oil/ammoniacal-solution
 * tiles all set it), resolving what was previously an unverified inference.
 */
export interface TilePrototypeShape {
  fluid?: string;
}

/** Any prototype with `pumping_speed` can draw a tile's fluid (offshore-pump in vanilla; kept generic for mods). */
export interface FluidPumpPrototypeShape {
  pumping_speed?: number;
}

/**
 * The spoilage fields on an item prototype (e.g. iron-bacteria -> iron-ore
 * in 3600 ticks). `spoil_result` is absent for items that spoil away
 * entirely via `spoil_to_trigger_result` instead (biter-egg, pentapod-egg)
 * — those aren't a producer path for anything, so both fields are optional.
 */
export interface ItemPrototypeShape {
  spoil_ticks?: number;
  spoil_result?: string;
}

/**
 * The map-gen fields that determine what actually spawns on a planet.
 * `autoplace_settings.entity.settings`/`.tile.settings` are keyed by the
 * entity/tile names placed there — the keys are what matter, not the
 * (mod-defined, often empty) per-name override values.
 */
export interface PlanetPrototypeShape {
  map_gen_settings?: {
    autoplace_settings?: {
      entity?: { settings?: Record<string, unknown> };
      tile?: { settings?: Record<string, unknown> };
    };
  };
}
