import { fetchCachedJson } from "../http-cache.js";
import type { ApiDocMatch, PrototypeApiDoc, RuntimeApiDoc, RuntimeApiDefine } from "./types.js";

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
 * Recursively walks a `defines.*` tree (each group nests further groups via
 * `subkeys`, e.g. `defines.riding.direction`), collecting every named group
 * — not its leaf `values` members, which stay out of scope the same way
 * prototype-value substring matching does (see search_prototype for that;
 * this is exact-name only) — along with its full dotted path for
 * disambiguation (`riding.direction`, or just `direction` at the top level).
 */
function collectDefineMatches(defines: RuntimeApiDefine[], name: string, path: string[] = []): ApiDocMatch[] {
  const matches: ApiDocMatch[] = [];
  for (const define of defines) {
    const fullPath = [...path, define.name];
    if (define.name === name) {
      matches.push({ section: "runtime.defines", entry: define, context: fullPath.join(".") });
    }
    if (define.subkeys) matches.push(...collectDefineMatches(define.subkeys, name, fullPath));
  }
  return matches;
}

/**
 * Looks up a name across both the runtime and prototype API docs — a
 * `LuaXxx` runtime class or one of its own methods by bare name, a runtime
 * concept, an event, a `defines.*` group, a prototype type like
 * "RecipePrototype", or a prototype helper type. A name can legitimately
 * appear in more than one section (or more than once within the same
 * section — e.g. several classes each have their own "destroy" method), so
 * this returns every match rather than the first hit.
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

  const runtimeEvent = runtime.data.events.find((e) => e.name === name);
  if (runtimeEvent) matches.push({ section: "runtime.events", entry: runtimeEvent });

  matches.push(...collectDefineMatches(runtime.data.defines, name));

  for (const klass of runtime.data.classes) {
    const method = klass.methods?.find((m) => m.name === name);
    if (method) matches.push({ section: "runtime.methods", entry: method, context: klass.name });
  }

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
