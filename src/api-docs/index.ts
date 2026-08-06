import { fetchCachedJson } from "../http-cache.js";
import type { ApiDocMatch, PrototypeApiDoc, RuntimeApiDoc } from "./types.js";

const RUNTIME_API_URL = "https://lua-api.factorio.com/latest/runtime-api.json";
const PROTOTYPE_API_URL = "https://lua-api.factorio.com/latest/prototype-api.json";

export interface LookupApiResult {
  matches: ApiDocMatch[];
  source: {
    runtimeApiVersion: string;
    prototypeApiVersion: string;
  };
}

/**
 * Looks up a name (e.g. "LuaEntity", "RecipePrototype", "ItemIDAndCount")
 * across both the runtime and prototype API docs. A name can legitimately
 * appear in more than one section, so this returns every match rather than
 * the first hit.
 */
export async function lookupApi(name: string): Promise<LookupApiResult> {
  const [runtime, prototype] = await Promise.all([
    fetchCachedJson<RuntimeApiDoc>(RUNTIME_API_URL, "api-docs/runtime-api.json"),
    fetchCachedJson<PrototypeApiDoc>(PROTOTYPE_API_URL, "api-docs/prototype-api.json"),
  ]);

  const matches: ApiDocMatch[] = [];

  const runtimeClass = runtime.data.classes.find((c) => c.name === name);
  if (runtimeClass) matches.push({ section: "runtime.classes", entry: runtimeClass });

  const runtimeConcept = runtime.data.concepts.find((c) => c.name === name);
  if (runtimeConcept) matches.push({ section: "runtime.concepts", entry: runtimeConcept });

  const prototypeEntry = prototype.data.prototypes.find((p) => p.name === name);
  if (prototypeEntry) matches.push({ section: "prototype.prototypes", entry: prototypeEntry });

  const typeEntry = prototype.data.types.find((t) => t.name === name);
  if (typeEntry) matches.push({ section: "prototype.types", entry: typeEntry });

  return {
    matches,
    source: {
      runtimeApiVersion: runtime.data.application_version,
      prototypeApiVersion: prototype.data.application_version,
    },
  };
}
