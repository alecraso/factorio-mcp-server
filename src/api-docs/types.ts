// Minimal shape of lua-api.factorio.com's JSON exports — only the fields
// this module reads. Each doc has far more structure (full method/property
// signatures, examples, etc.); named entries are passed through as `unknown`
// and returned as-is rather than re-typed field by field.

export interface RuntimeApiClassMethod {
  name: string;
}

export interface RuntimeApiClass {
  name: string;
  methods?: RuntimeApiClassMethod[];
  /** Untyped here (this module never reads into an individual attribute) — only its presence/absence matters for section-scoping (see scopeClassEntry in index.ts). */
  attributes?: unknown[];
  operators?: unknown[];
}

/** A `defines.*` group, e.g. `defines.riding` — nests via `subkeys` (e.g. `defines.riding.direction`), not a `defines` field of its own. */
export interface RuntimeApiDefine {
  name: string;
  subkeys?: RuntimeApiDefine[];
}

export interface RuntimeApiDoc {
  application_version: string;
  api_version: number;
  stage: "runtime";
  classes: RuntimeApiClass[];
  concepts: { name: string }[];
  events: { name: string }[];
  defines: RuntimeApiDefine[];
}

export interface PrototypeApiDoc {
  application_version: string;
  api_version: number;
  stage: "prototype";
  prototypes: { name: string }[];
  types: { name: string }[];
}

export type ApiDocSection =
  | "runtime.classes"
  | "runtime.concepts"
  | "runtime.events"
  | "runtime.defines"
  | "runtime.methods"
  | "prototype.prototypes"
  | "prototype.types";

export interface ApiDocMatch {
  section: ApiDocSection;
  entry: unknown;
  /** Disambiguating context a bare name alone doesn't carry: the owning class for a "runtime.methods" match, or the full dotted path for a "runtime.defines" match (e.g. "riding.direction") — equal to `name` itself for a top-level define. */
  context?: string;
}
