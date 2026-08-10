import { getDataRaw, getLocaleData } from "./index.js";
import { listPlanetResources } from "./planets.js";
import {
  getIngredientProducerIndex,
  getRecyclingProducerIndex,
  getSpoilageProducerIndex,
  getResourceProducerIndex,
  getResourceCategoryIndex,
  getTileFluidIndex,
  getPumpingCandidates,
} from "./indexes.js";
import { pickMachine, resolveTargetResult, lookupName, productivityAdjustedAmount, isRecipePlanetCompatible } from "./ratio.js";
import type { DataRaw, DataRawResult } from "./types.js";
import type {
  RecipeIngredientOrProduct,
  RecipePrototypeShape,
  MiningDrillPrototypeShape,
  ResourcePrototypeShape,
  FluidPumpPrototypeShape,
  ItemPrototypeShape,
} from "./prototype-types.js";

const DEFAULT_MAX_DEPTH = 15;

export interface CalculateProductionChainOptions {
  recipeName: string;
  targetRatePerSecond: number;
  /** Which of the root recipe's results to target, for multi-result recipes. Same resolution as calculate_ratio. */
  targetResultName?: string;
  /** Safety guard against runaway/cyclic expansion. Default 15. */
  maxDepth?: number;
  /** Force a specific producing recipe for an ingredient, keyed by "type:name" (e.g. "fluid:petroleum-gas"), when more than one recipe produces it. */
  recipeSelections?: Record<string, string>;
  /**
   * When given, mining/pumping producer selection is restricted to what
   * list_planet_resources actually reports for this planet — a resource or
   * tile-pumpable fluid existing in data.raw doesn't mean it's available
   * here (e.g. calcite exists but doesn't autoplace on Gleba; Vulcanus's
   * sulfuric-acid-geyser doesn't autoplace on Fulgora). Recipe producers are
   * also excluded when every machine that can craft them requires zero
   * gravity (space-platform-only, e.g. the crusher) — a planet surface can
   * never build one (#54). Spoilage producers are otherwise unaffected —
   * they aren't planet-restricted the way raw resources or space-only
   * machines are. A leaf with no planet-viable producer at all comes back
   * `kind: "unresolved"` with `unresolvedReason` explaining why, rather than
   * silently defaulting to an off-planet resource or an unbuildable recipe.
   */
  planetName?: string;
  /**
   * Recycling recipes (categories includes "recycling") are excluded from
   * ingredient resolution by default — sidesteps the cyclic complexity they
   * introduce (a recycling recipe often loops back toward the very item
   * category it recycles). Set true to allow them, strictly as a
   * last-resort producer: only considered for an ingredient with no
   * mining/pumping/recipe/spoilage producer at all (on-planet, if
   * planetName is also given) — never preferred over, or even surfaced
   * alongside, a producer that already works. Needed to model Fulgora's
   * early economy, which is fundamentally scrap-recycling-driven (#47).
   * recipeSelections can still force a specific recycling recipe even with
   * this left false — an explicit override always wins.
   */
  allowRecycling?: boolean;
}

interface PlanetContext {
  planetName: string;
  resourceNames: Set<string>;
  pumpableFluids: Set<string>;
}

export interface ChainNodeMachine {
  type: string;
  name: string;
  displayName: string | null;
  speed: number;
}

export interface ChainNode {
  key: string;
  type: string;
  name: string;
  displayName: string | null;
  /** Minimum depth from the root at which this node was first required — for grouping into a presentable build order. */
  depth: number;
  kind: "recipe" | "mining" | "pumping" | "spoilage" | "unresolved" | "depth-limit";
  /** Total demand for this node, aggregated across every branch that needs it — never duplicated per-branch. */
  ratePerSecond: number;
  /** kind "unresolved" only: set specifically when planetName was given and this ingredient has a producer in data.raw that just isn't available on that planet — distinct from having no producer at all. */
  unresolvedReason?: string;
  /** For kind "spoilage", the name of the item that spoils into this one rather than a crafting recipe. */
  recipeName?: string;
  /** Other recipes (or, for an item with a spoilage producer, the spoiling item's name) that also produce this ingredient, not chosen — pass recipeSelections to override. */
  alternateRecipes?: string[];
  machine?: ChainNodeMachine;
  cycleTimeSeconds?: number;
  outputPerCycle?: number;
  machinesNeededExact?: number;
  machinesNeeded?: number;
  /** kind "spoilage" only: ticks until the source item spoils into this one — a buffer-time note, not a throughput constraint (output rate always equals input rate). */
  spoilTicks?: number;
  /** Informational only — byproducts are not credited back against demand elsewhere in the chain. */
  byproducts?: { type: string; name: string; ratePerSecond: number }[];
  /** Keys of this node's ingredient nodes, for reconstructing structure from the flat list. */
  childKeys: string[];
  /** True if this node sits in a genuine cycle (rare — recycling recipes are already excluded) and its rate is a best-effort approximation, not an exact steady-state value. */
  approximate?: true;
}

export interface ProductionChainResult {
  recipe: string;
  targetResult: string;
  targetRatePerSecond: number;
  /** Flat, root-first list — group by `depth` for a tiered build order. A node's `ratePerSecond` already sums demand across every branch that needs it. */
  nodes: ChainNode[];
  source: DataRawResult["source"];
}

export interface CalculateProductionChainDeps {
  getDataRaw: typeof getDataRaw;
  getLocaleData: typeof getLocaleData;
  listPlanetResources: typeof listPlanetResources;
}

const defaultDeps: CalculateProductionChainDeps = { getDataRaw, getLocaleData, listPlanetResources };

interface ChildEdge {
  key: string;
  type: string;
  name: string;
  amountPerCycle: number;
}

interface StructureNode {
  key: string;
  type: string;
  name: string;
  depth: number;
  kind: ChainNode["kind"];
  recipeName?: string;
  alternateRecipes?: string[];
  machine?: ChainNodeMachine;
  cycleTimeSeconds: number;
  outputPerCycle: number;
  byproducts?: { type: string; name: string; amount: number }[];
  spoilTicks?: number;
  unresolvedReason?: string;
  children: ChildEdge[];
}

type RecipeNodeShape = Pick<
  StructureNode,
  "machine" | "cycleTimeSeconds" | "outputPerCycle" | "byproducts" | "children"
>;

/** Builds a recipe-backed node's producer shape for a specific recipe already resolved to a specific target result. */
function buildRecipeNode(dataRaw: DataRaw, recipe: RecipePrototypeShape, target: RecipeIngredientOrProduct): RecipeNodeShape {
  const categories = recipe.categories ?? [recipe.category ?? "crafting"];
  const { type: machineType, name: machineName, prototype: machine } = pickMachine(dataRaw, categories);
  const craftingSpeed = machine.crafting_speed ?? 1;
  const baseEnergyRequired = recipe.energy_required ?? 0.5;
  const productivity = machine.effect_receiver?.base_effect?.productivity ?? 0;
  const cycleTimeSeconds = baseEnergyRequired / craftingSpeed;
  const results = recipe.results ?? [];
  const outputPerCycle = productivityAdjustedAmount(target, productivity);
  const byproducts = results
    .filter((r) => r !== target)
    .map((r) => ({ type: r.type, name: r.name, amount: productivityAdjustedAmount(r, productivity) }));
  const children: ChildEdge[] = (recipe.ingredients ?? []).map((ing) => ({
    key: `${ing.type}:${ing.name}`,
    type: ing.type,
    name: ing.name,
    amountPerCycle: ing.amount,
  }));
  return {
    machine: { type: machineType, name: machineName, displayName: null, speed: craftingSpeed },
    cycleTimeSeconds,
    outputPerCycle,
    byproducts,
    children,
  };
}

/**
 * Ranks a candidate recipe for producing `targetName`, preferring ones
 * where it's clearly the intended product rather than an incidental
 * byproduct — this matters a lot here: picking a byproduct-only producer
 * as an ingredient's default can create an artificial cycle back through
 * that recipe's own ingredients (e.g. quantum-processor produces
 * fluoroketone-hot as a byproduct but *consumes* fluoroketone-cold, which
 * is itself made from fluoroketone-hot — a false loop that the real
 * producer, the single-result "fluoroketone" recipe, doesn't have).
 * Order: recipe named the same as the target > target is main_product >
 * target is the recipe's only/first result > anything else (explicit
 * byproduct — main_product set to something other than the target).
 */
function scoreProducerRecipe(recipe: RecipePrototypeShape, recipeName: string, targetName: string): number {
  if (recipeName === targetName) return 3;
  if (recipe.main_product) return recipe.main_product === targetName ? 2 : -1;
  const results = recipe.results ?? [];
  if (results.length <= 1 || results[0]?.name === targetName) return 1;
  return 0;
}

/**
 * True for the base game's barrel-fill/empty recipes (item-subgroup
 * "fill-barrel"/"empty-barrel", e.g. crude-oil-barrel/empty-crude-oil-barrel)
 * — never a genuine producer for the fluid/item they nominally "produce",
 * since filling a barrel needs the very fluid emptying one claims to produce
 * (#55). Structurally the same problem the self-referencing-recycling-recipe
 * filter solves for recycling, just one hop removed: the barrel item itself
 * has no other source.
 */
function isBarrelLogisticsRecipe(dataRaw: DataRaw, recipeName: string): boolean {
  const recipe = dataRaw.recipe?.[recipeName] as RecipePrototypeShape | undefined;
  return recipe?.subgroup === "fill-barrel" || recipe?.subgroup === "empty-barrel";
}

function pickBestProducerRecipe(dataRaw: DataRaw, candidates: string[], targetName: string): string {
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const candidateName of candidates) {
    const recipe = dataRaw.recipe?.[candidateName] as RecipePrototypeShape;
    const score = scoreProducerRecipe(recipe, candidateName, targetName);
    if (score > bestScore) {
      bestScore = score;
      best = candidateName;
    }
  }
  return best;
}

function buildRecipeProducer(
  dataRaw: DataRaw,
  chosenName: string,
  type: string,
  name: string,
  allCandidates: string[],
): Pick<StructureNode, "kind" | "recipeName" | "alternateRecipes" | "machine" | "cycleTimeSeconds" | "outputPerCycle" | "byproducts" | "children"> {
  const recipe = dataRaw.recipe?.[chosenName] as RecipePrototypeShape;
  const target = (recipe.results ?? []).find((r) => r.type === type && r.name === name)!;
  return {
    kind: "recipe",
    recipeName: chosenName,
    alternateRecipes: allCandidates.filter((r) => r !== chosenName),
    ...buildRecipeNode(dataRaw, recipe, target),
  };
}

/**
 * Builds a spoilage-backed node: `spoilingItemName` spoils 1:1 into the
 * target item after `spoil_ticks`. Unlike a recipe there's no machine or
 * energy cost — output rate always equals input rate, so cycleTimeSeconds/
 * outputPerCycle are set to trivial values purely so propagateDemand's
 * generic math (which every node kind shares) passes demand straight
 * through to the spoiling item unchanged; spoil_ticks itself is carried
 * separately as an informational buffer-time note, not a throughput
 * constraint.
 */
function buildSpoilageProducer(
  dataRaw: DataRaw,
  spoilingItemName: string,
  allCandidates: string[],
): Pick<StructureNode, "kind" | "recipeName" | "alternateRecipes" | "cycleTimeSeconds" | "outputPerCycle" | "spoilTicks" | "children"> {
  const item = dataRaw.item?.[spoilingItemName] as ItemPrototypeShape | undefined;
  return {
    kind: "spoilage",
    recipeName: spoilingItemName,
    alternateRecipes: allCandidates.filter((c) => c !== spoilingItemName),
    cycleTimeSeconds: 1,
    outputPerCycle: 1,
    spoilTicks: item?.spoil_ticks,
    children: [{ key: `item:${spoilingItemName}`, type: "item", name: spoilingItemName, amountPerCycle: 1 }],
  };
}

interface ResolveResult {
  producer: Pick<
    StructureNode,
    "kind" | "recipeName" | "alternateRecipes" | "machine" | "cycleTimeSeconds" | "outputPerCycle" | "byproducts" | "spoilTicks" | "children"
  > | null;
  /**
   * Set only when `producer` is null and there's something more specific to
   * say than "no producer at all": either planetContext was given and a
   * candidate exists in data.raw but isn't available on this planet, or
   * every recipe candidate was barrel-fill/empty logistics (#55), which
   * never counts as a genuine producer regardless of planet.
   */
  unresolvedReason?: string;
}

/**
 * Resolves how a single ingredient (`type`:`name`) is produced. Priority:
 * an explicit recipeSelections override (matched against recipes first,
 * then spoilage sources, then recycling sources) > mining (when the name is
 * a `resource` prototype) > tile-pumping (when `type` is "fluid" and a tile
 * autoplacing the fluid exists) > a producing recipe (see
 * scoreProducerRecipe for how alternates are ranked) > spoilage (an item Y
 * where Y.spoil_result equals this one, e.g. iron-bacteria -> iron-ore) > a
 * recycling recipe, only when `allowRecycling` is set and nothing above
 * produced anything at all (#47 — excluded by default, same as
 * `getIngredientProducerIndex`, to sidestep the cyclic complexity recycling
 * recipes tend to introduce; never preferred over, or surfaced alongside, a
 * producer that already works) > unresolved if none apply.
 *
 * Mining and tile-pumping both outrank any recipe producer for the same
 * reason: a free/raw physical source shouldn't lose to a recipe that only
 * incidentally produces the same thing — water/heavy-oil, for instance, each
 * have a single-result "genuine" manufacturing recipe (ice-melting,
 * simple-coal-liquefaction) that exists specifically as a fallback for when
 * the free tile source isn't available; pumping should still win over those
 * when the tile source *is* available (#46). Separately, barrel-fill/empty
 * recipes (crude-oil-barrel, empty-crude-oil-barrel, and their equivalents
 * for every other barrelable fluid) are excluded from the recipe-candidate
 * pool entirely rather than merely outranked — filling a barrel needs the
 * very fluid emptying one claims to produce, so unlike ice-melting they're
 * never a genuine source at all, not even as a last resort when mining/
 * pumping aren't available (#55). Spoilage sits below recipes: it's only the
 * default producer when no recipe or resource/tile claims the ingredient
 * first. Recipe and spoilage candidates are always merged into
 * `alternateRecipes` together (whichever producer kind is actually chosen),
 * so either can be forced via recipeSelections the same way — a recycling
 * recipe (like an excluded barrel recipe) is never included in that merged
 * list, only in its own alternateRecipes when it's the one actually chosen.
 *
 * When `planetContext` is given, mining and pumping candidates are
 * restricted to what actually autoplays on that planet — a resource or
 * tile-pumpable fluid existing in data.raw at all doesn't mean it's
 * available here. Recipe candidates are restricted too, but along a
 * different axis: a recipe is excluded only when *every* machine able to
 * craft it requires zero gravity (space-platform-only, e.g. the crusher for
 * "crushing") — most recipes have no such restriction and work identically
 * everywhere, unlike raw resources (#54). Spoilage/recycling producers are
 * never planet-filtered — spoilage has no machine to restrict, and recycling
 * is opt-in/last-resort regardless. recipeSelections still wins outright
 * over all of the above (planet filtering, the gravity check, and the
 * allowRecycling gate) — an explicit override is trusted as-is.
 */
function resolveProducer(
  dataRaw: DataRaw,
  type: string,
  name: string,
  recipeSelections: Record<string, string>,
  planetContext: PlanetContext | undefined,
  allowRecycling: boolean,
): ResolveResult {
  const key = `${type}:${name}`;
  const producerRecipes = getIngredientProducerIndex(dataRaw).get(key) ?? [];
  const spoilageProducers = getSpoilageProducerIndex(dataRaw).get(key) ?? [];
  const recyclingProducers = getRecyclingProducerIndex(dataRaw).get(key) ?? [];
  // Barrel-fill/empty recipes are excluded from ordinary candidacy (#55) —
  // producerRecipes itself stays unfiltered so an explicit recipeSelections
  // override can still force one below, same precedent as the recycling gate.
  const genuineProducerRecipes = producerRecipes.filter((r) => !isBarrelLogisticsRecipe(dataRaw, r));
  const allProducerCandidates = [...genuineProducerRecipes, ...spoilageProducers];
  const forced = recipeSelections[key];
  if (forced) {
    if (producerRecipes.includes(forced)) {
      return { producer: buildRecipeProducer(dataRaw, forced, type, name, allProducerCandidates) };
    }
    if (spoilageProducers.includes(forced)) {
      return { producer: buildSpoilageProducer(dataRaw, forced, allProducerCandidates) };
    }
    // A forced recycling recipe is honored even with allowRecycling left
    // false — an explicit override always wins, same as it does for
    // planet filtering above.
    if (recyclingProducers.includes(forced)) {
      return { producer: buildRecipeProducer(dataRaw, forced, type, name, recyclingProducers) };
    }
    throw new Error(`recipeSelections["${key}"] = "${forced}" doesn't produce ${type}:${name}.`);
  }

  const resourceNames = getResourceProducerIndex(dataRaw).get(key) ?? [];
  const planetResourceNames = planetContext ? resourceNames.filter((n) => planetContext.resourceNames.has(n)) : resourceNames;
  const resource = planetResourceNames.length > 0 ? (dataRaw.resource?.[planetResourceNames[0]] as ResourcePrototypeShape | undefined) : undefined;
  if (resource?.minable) {
    const category = resource.category ?? "basic-solid";
    const drillCandidates = getResourceCategoryIndex(dataRaw).get(category) ?? [];
    if (drillCandidates.length === 0) {
      throw new Error(`No mining drill found for resource category "${category}" (resource "${name}").`);
    }
    let best: { type: string; name: string; prototype: MiningDrillPrototypeShape } | null = null;
    for (const ref of drillCandidates) {
      const prototype = dataRaw[ref.type]?.[ref.name] as MiningDrillPrototypeShape | undefined;
      const speed = prototype?.mining_speed ?? 0;
      if (!best || speed > (best.prototype.mining_speed ?? 0)) {
        best = { ...ref, prototype: prototype ?? {} };
      }
    }
    const drill = best!;
    const miningSpeed = drill.prototype.mining_speed ?? 1;
    const miningTime = resource.minable.mining_time ?? 1;
    const cycleTimeSeconds = miningTime / miningSpeed;
    const outputPerCycle = resource.minable.results
      ? (resource.minable.results.find((r) => r.name === name)?.amount ?? 1)
      : (resource.minable.amount ?? 1);
    const children: ChildEdge[] = [];
    if (resource.minable.required_fluid) {
      children.push({
        key: `fluid:${resource.minable.required_fluid}`,
        type: "fluid",
        name: resource.minable.required_fluid,
        amountPerCycle: resource.minable.fluid_amount ?? 0,
      });
    }
    return {
      producer: {
        kind: "mining",
        alternateRecipes: allProducerCandidates.length > 0 ? allProducerCandidates : undefined,
        machine: { type: drill.type, name: drill.name, displayName: null, speed: miningSpeed },
        cycleTimeSeconds,
        outputPerCycle,
        children,
      },
    };
  }

  // Tile-pumping beats any recipe producer for the same reason mining does
  // above: a free/raw source shouldn't lose to a recipe that only
  // incidentally produces it. Concretely, water/heavy-oil each have a
  // barrel-emptying recipe (empty-water-barrel, empty-heavy-oil-barrel) —
  // the exact fluid equivalent of the crude-oil-barrel case mining's own
  // docstring calls out — plus single-result "genuine" recipes (ice-melting
  // for water, simple-coal-liquefaction for heavy-oil) that exist
  // specifically as a manufactured fallback for when the free tile source
  // isn't available; pumping should still win over those too when the tile
  // source *is* available (#46).
  let pumpTiles: string[] = [];
  let planetPumpable = true;
  if (type === "fluid") {
    pumpTiles = getTileFluidIndex(dataRaw).get(name) ?? [];
    planetPumpable = !planetContext || planetContext.pumpableFluids.has(name);
    if (pumpTiles.length > 0 && planetPumpable) {
      const pumps = getPumpingCandidates(dataRaw);
      let best: { type: string; name: string; prototype: FluidPumpPrototypeShape } | null = null;
      for (const ref of pumps) {
        const prototype = dataRaw[ref.type]?.[ref.name] as FluidPumpPrototypeShape | undefined;
        const speed = prototype?.pumping_speed ?? 0;
        if (!best || speed > (best.prototype.pumping_speed ?? 0)) {
          best = { ...ref, prototype: prototype ?? {} };
        }
      }
      if (!best) {
        throw new Error(`No fluid pump prototype found to draw "${name}" from tiles [${pumpTiles.join(", ")}].`);
      }
      const pumpingSpeed = best.prototype.pumping_speed ?? 1;
      return {
        producer: {
          kind: "pumping",
          // Was never reachable before recipes/spoilage could still win over
          // pumping (#46) — now that pumping can beat them, their candidates
          // still need to surface here so recipeSelections can force one.
          alternateRecipes: allProducerCandidates.length > 0 ? allProducerCandidates : undefined,
          machine: { type: best.type, name: best.name, displayName: null, speed: pumpingSpeed },
          cycleTimeSeconds: 1,
          outputPerCycle: pumpingSpeed,
          children: [],
        },
      };
    }
  }

  // On a planet, a recipe craftable only in a zero-gravity (space-platform-
  // only) machine — e.g. metallic-asteroid-crushing, craftable only in the
  // crusher — can never actually be built here, so it's excluded from
  // selection the same way an off-planet resource/tile is above (#54).
  // allProducerCandidates stays built from genuineProducerRecipes (barrel
  // exclusion only) so a space-only recipe still surfaces as an alternate —
  // that exclusion is planet context, not a real invalidity, unlike barrel
  // logistics above.
  const planetViableProducerRecipes = planetContext
    ? genuineProducerRecipes.filter((candidateName) => {
        const candidate = dataRaw.recipe?.[candidateName] as RecipePrototypeShape;
        const categories = candidate.categories ?? [candidate.category ?? "crafting"];
        return isRecipePlanetCompatible(dataRaw, categories);
      })
    : genuineProducerRecipes;

  if (planetViableProducerRecipes.length > 0) {
    const chosenName = pickBestProducerRecipe(dataRaw, planetViableProducerRecipes, name);
    return { producer: buildRecipeProducer(dataRaw, chosenName, type, name, allProducerCandidates) };
  }

  if (spoilageProducers.length > 0) {
    return { producer: buildSpoilageProducer(dataRaw, spoilageProducers[0], allProducerCandidates) };
  }

  // Last resort, and only then: nothing else (mining, pumping, a normal
  // recipe, spoilage) produces this ingredient at all — recycling recipes
  // are never preferred over, or surfaced alongside, a producer that
  // already works (#47's non-goal). Tried before the off-planet diagnostics
  // below since a resolved recycling producer isn't actually unresolved.
  //
  // Filters out self-referencing candidates first: Factorio auto-generates
  // a trivial "X-recycling" recipe for most items (ingredient X -> a
  // reduced-probability chance of result X, e.g. holmium-ore-recycling) —
  // structurally useless as X's own producer (you'd need X to make X), but
  // otherwise ranks as a clean single-result match under the same scoring
  // buildRecipeProducer's alternates already use, so it has to be excluded
  // explicitly rather than left to that scoring to naturally avoid. Real
  // multi-output recycling recipes like scrap-recycling are unaffected —
  // this only filters the item being resolved out of its own producer's
  // ingredient list, not recycling recipes in general. Confirmed common
  // enough to matter in real data (roughly a third of all recycling
  // recipes), not a hypothetical edge case.
  if (allowRecycling && recyclingProducers.length > 0) {
    const nonSelfReferencing = recyclingProducers.filter((candidateName) => {
      const candidate = dataRaw.recipe?.[candidateName] as RecipePrototypeShape;
      return !(candidate.ingredients ?? []).some((ing) => ing.type === type && ing.name === name);
    });
    if (nonSelfReferencing.length > 0) {
      const chosenName = pickBestProducerRecipe(dataRaw, nonSelfReferencing, name);
      return { producer: buildRecipeProducer(dataRaw, chosenName, type, name, nonSelfReferencing) };
    }
  }

  if (planetContext && resourceNames.length > 0 && planetResourceNames.length === 0) {
    return {
      producer: null,
      unresolvedReason: `"${name}" is minable via [${resourceNames.join(", ")}], but none of those autoplace on ${planetContext.planetName} — needs an import or an alternate producer.`,
    };
  }

  if (planetContext && pumpTiles.length > 0 && !planetPumpable) {
    return {
      producer: null,
      unresolvedReason: `"${name}" is pumpable from tiles [${pumpTiles.join(", ")}], but those don't autoplace on ${planetContext.planetName} — needs an import or an alternate producer.`,
    };
  }

  // Every recipe candidate was barrel-fill/empty logistics (#55) — not a
  // genuine source, just circular repackaging of the same fluid/item. Checked
  // before the planet-specific reason below since this exclusion applies
  // regardless of planetContext.
  if (producerRecipes.length > 0 && genuineProducerRecipes.length === 0) {
    return {
      producer: null,
      unresolvedReason: `"${name}" is only producible via barrel-fill/empty logistics ([${producerRecipes.join(", ")}]), which needs an existing supply of the same fluid rather than being a genuine source — needs an import or an alternate producer.`,
    };
  }

  if (planetContext && genuineProducerRecipes.length > 0 && planetViableProducerRecipes.length === 0) {
    return {
      producer: null,
      unresolvedReason: `"${name}" is produced by [${genuineProducerRecipes.join(", ")}], but every one of those is only craftable in a space-platform-only machine — needs an import or an alternate producer on ${planetContext.planetName}.`,
    };
  }

  return { producer: null };
}

/**
 * Breadth-first discovery of the ingredient graph's structure (producers +
 * edges), independent of any target rate. BFS (rather than DFS) matters
 * here: a node reachable at a shallow depth via one branch must not get
 * stuck depth-limited just because a *deeper* branch reached it first
 * during a depth-first walk — processing level-by-level guarantees a node
 * is always first discovered via its shortest path. `queued` tracks every
 * key that's already been enqueued (root's initial children are pre-seeded
 * by the caller) so a shared or cyclic edge back to an in-progress node is
 * simply not re-enqueued — the edge itself is still recorded in its
 * parent's `children`, and propagateDemand's cycle-breaking fallback
 * handles resolving demand through it. This also means no separate
 * ancestor-path cycle guard is needed: a key can only ever be enqueued
 * once, so the walk is always finite.
 */
function discoverStructure(
  dataRaw: DataRaw,
  queue: { type: string; name: string; depth: number }[],
  maxDepth: number,
  recipeSelections: Record<string, string>,
  nodes: Map<string, StructureNode>,
  queued: Set<string>,
  planetContext: PlanetContext | undefined,
  allowRecycling: boolean,
): void {
  while (queue.length > 0) {
    const { type, name, depth } = queue.shift()!;
    const key = `${type}:${name}`;

    if (depth > maxDepth) {
      nodes.set(key, { key, type, name, depth, kind: "depth-limit", cycleTimeSeconds: 1, outputPerCycle: 1, children: [] });
      continue;
    }

    const { producer, unresolvedReason } = resolveProducer(dataRaw, type, name, recipeSelections, planetContext, allowRecycling);
    if (!producer) {
      nodes.set(key, { key, type, name, depth, kind: "unresolved", cycleTimeSeconds: 1, outputPerCycle: 1, unresolvedReason, children: [] });
      continue;
    }

    nodes.set(key, { key, type, name, depth, ...producer });
    for (const child of producer.children) {
      const childKey = `${child.type}:${child.name}`;
      if (queued.has(childKey)) continue;
      queued.add(childKey);
      queue.push({ type: child.type, name: child.name, depth: depth + 1 });
    }
  }
}

/**
 * Propagates the target rate down through the structure via Kahn's
 * topological sort: a node's demand is only finalized once every parent
 * that needs it has been processed, so a shared ingredient's total across
 * branches is a single sum, not a per-branch duplicate.
 *
 * `discoverStructure`'s "enqueue once" rule stops the graph walk itself
 * from recursing forever, but a genuine cycle in the data (e.g. two
 * recipes that are each other's ingredient — excluding recycling recipes
 * removes the main source of this, but not every possible one) still has
 * no node with in-degree 0, so
 * Kahn's queue would stall with those nodes — and everything gated behind
 * them — never processed. When that happens, this force-processes one
 * remaining node using whatever demand it has accumulated so far (an
 * approximation for a cyclic quantity, flagged via the returned
 * `approximate` set) to break the deadlock and keep going, rather than
 * silently dropping the rest of the graph from the output.
 */
function propagateDemand(
  rootKey: string,
  targetRate: number,
  nodes: Map<string, StructureNode>,
): { demand: Map<string, number>; order: string[]; approximate: Set<string> } {
  const inDegree = new Map<string, number>();
  for (const node of nodes.values()) {
    for (const child of node.children) {
      inDegree.set(child.key, (inDegree.get(child.key) ?? 0) + 1);
    }
  }

  const demand = new Map<string, number>();
  demand.set(rootKey, targetRate);
  const queue: string[] = [rootKey];
  const order: string[] = [];
  const processed = new Set<string>();
  const approximate = new Set<string>();

  while (order.length < nodes.size) {
    if (queue.length === 0) {
      const stuck = [...nodes.keys()].find((k) => !processed.has(k));
      if (stuck === undefined) break;
      approximate.add(stuck);
      queue.push(stuck);
    }
    const key = queue.shift()!;
    if (processed.has(key)) continue;
    processed.add(key);
    order.push(key);
    const node = nodes.get(key)!;
    const nodeDemand = demand.get(key) ?? 0;
    const cyclesPerSecond = node.outputPerCycle > 0 ? nodeDemand / node.outputPerCycle : 0;
    for (const child of node.children) {
      const contribution = cyclesPerSecond * child.amountPerCycle;
      demand.set(child.key, (demand.get(child.key) ?? 0) + contribution);
      const remaining = (inDegree.get(child.key) ?? 1) - 1;
      inDegree.set(child.key, remaining);
      if (remaining <= 0 && !processed.has(child.key)) queue.push(child.key);
    }
  }

  return { demand, order, approximate };
}

/**
 * Expands a recipe's ingredients recursively down through their own
 * producing recipes (or mining drills / fluid pumps for raw resources),
 * aggregating demand for any ingredient shared across branches into a
 * single total rather than duplicating it per branch. Recycling recipes
 * are excluded from the producer index entirely, sidestepping the cyclic
 * complexity they'd otherwise introduce; any other cycle (or a chain
 * deeper than maxDepth) is cut and flagged rather than recursed forever.
 *
 * Every level auto-picks its own crafting machine / mining drill / pump —
 * same as calculate_ratio with no machine override — so this deliberately
 * doesn't support per-level modules or beacons; use calculate_ratio for
 * tuning an individual recipe. Byproducts are reported per node but not
 * credited back against demand elsewhere in the chain.
 */
export async function calculateProductionChain(
  options: CalculateProductionChainOptions,
  deps: CalculateProductionChainDeps = defaultDeps,
): Promise<ProductionChainResult> {
  const { dataRaw, source } = await deps.getDataRaw();
  const locale = await deps.getLocaleData().catch(() => null);

  const recipe = dataRaw.recipe?.[options.recipeName] as RecipePrototypeShape | undefined;
  if (!recipe) {
    throw new Error(`No recipe found named "${options.recipeName}".`);
  }
  const results = recipe.results ?? [];
  const target = resolveTargetResult(results, recipe, options.recipeName, options.targetResultName);
  const rootKey = `${target.type}:${target.name}`;
  const recipeSelections = options.recipeSelections ?? {};
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

  let planetContext: PlanetContext | undefined;
  if (options.planetName) {
    const planetResources = await deps.listPlanetResources(options.planetName);
    planetContext = {
      planetName: options.planetName,
      resourceNames: new Set([
        ...planetResources.resources.map((r) => r.name),
        ...planetResources.otherMinableEntities.map((e) => e.name),
      ]),
      pumpableFluids: new Set(planetResources.pumpableTileFluids),
    };
  }

  const structureNodes = new Map<string, StructureNode>();
  const queued = new Set<string>([rootKey]);
  // Root is pinned to the caller's chosen recipe rather than whatever
  // resolveProducer's own default would pick for this ingredient.
  const rootShape = buildRecipeNode(dataRaw, recipe, target);
  structureNodes.set(rootKey, {
    key: rootKey,
    type: target.type,
    name: target.name,
    depth: 0,
    kind: "recipe",
    recipeName: options.recipeName,
    alternateRecipes: [
      ...(getIngredientProducerIndex(dataRaw).get(rootKey) ?? []),
      ...(getSpoilageProducerIndex(dataRaw).get(rootKey) ?? []),
    ].filter((r) => r !== options.recipeName),
    ...rootShape,
  });
  const initialQueue = rootShape.children
    .filter((child) => {
      const childKey = `${child.type}:${child.name}`;
      if (queued.has(childKey)) return false;
      queued.add(childKey);
      return true;
    })
    .map((child) => ({ type: child.type, name: child.name, depth: 1 }));
  discoverStructure(dataRaw, initialQueue, maxDepth, recipeSelections, structureNodes, queued, planetContext, options.allowRecycling ?? false);

  const { demand, order, approximate } = propagateDemand(rootKey, options.targetRatePerSecond, structureNodes);

  const nodes: ChainNode[] = order.map((key) => {
    const s = structureNodes.get(key)!;
    const nodeDemand = demand.get(key) ?? 0;
    const cyclesPerSecond = s.outputPerCycle > 0 ? nodeDemand / s.outputPerCycle : 0;
    const machinesNeededExact = cyclesPerSecond * s.cycleTimeSeconds;
    const hasProducer = s.kind === "recipe" || s.kind === "mining" || s.kind === "pumping";
    return {
      key: s.key,
      type: s.type,
      name: s.name,
      displayName: lookupName(locale, s.name),
      depth: s.depth,
      kind: s.kind,
      ratePerSecond: nodeDemand,
      recipeName: s.recipeName,
      alternateRecipes: s.alternateRecipes && s.alternateRecipes.length > 0 ? s.alternateRecipes : undefined,
      machine: s.machine ? { ...s.machine, displayName: lookupName(locale, s.machine.name) } : undefined,
      cycleTimeSeconds: hasProducer ? s.cycleTimeSeconds : undefined,
      outputPerCycle: hasProducer ? s.outputPerCycle : undefined,
      machinesNeededExact: hasProducer ? machinesNeededExact : undefined,
      machinesNeeded: hasProducer ? Math.ceil(machinesNeededExact) : undefined,
      byproducts: s.byproducts?.map((b) => ({ type: b.type, name: b.name, ratePerSecond: b.amount * cyclesPerSecond })),
      spoilTicks: s.spoilTicks,
      unresolvedReason: s.unresolvedReason,
      childKeys: s.children.map((c) => c.key),
      approximate: approximate.has(key) ? true : undefined,
    };
  });

  return {
    recipe: options.recipeName,
    targetResult: target.name,
    targetRatePerSecond: options.targetRatePerSecond,
    nodes,
    source,
  };
}
