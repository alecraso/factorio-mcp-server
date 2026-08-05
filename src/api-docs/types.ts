// Minimal shape of lua-api.factorio.com's JSON exports — only the fields
// this module reads. Each doc has far more structure (full method/property
// signatures, examples, etc.); named entries are passed through as `unknown`
// and returned as-is rather than re-typed field by field.

export interface RuntimeApiDoc {
  application_version: string;
  api_version: number;
  stage: "runtime";
  classes: { name: string }[];
  concepts: { name: string }[];
}

export interface PrototypeApiDoc {
  application_version: string;
  api_version: number;
  stage: "prototype";
  prototypes: { name: string }[];
  types: { name: string }[];
}

export type ApiDocSection = "runtime.classes" | "runtime.concepts" | "prototype.prototypes" | "prototype.types";

export interface ApiDocMatch {
  section: ApiDocSection;
  entry: unknown;
}
