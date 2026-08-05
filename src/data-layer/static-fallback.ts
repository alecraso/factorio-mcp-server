import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import type { DataRawResult } from "./types.js";

// No snapshot is vendored yet — see Ticket 2 open question on redistribution
// licensing (does shipping a generated data-raw-dump.json in this repo
// require anything beyond what community tools already do?). Once resolved,
// drop a generated `static/data-raw-dump.json` + `static/meta.json`
// (factorioVersion, mods, pinnedTag) next to this file and this will pick
// it up automatically — no code change needed.
const STATIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "static");

export async function loadStaticFallback(): Promise<DataRawResult | null> {
  try {
    const [dataRaw, meta] = await Promise.all([
      readFile(join(STATIC_DIR, "data-raw-dump.json"), "utf8").then(JSON.parse),
      readFile(join(STATIC_DIR, "meta.json"), "utf8").then(JSON.parse),
    ]);
    return {
      dataRaw,
      source: { kind: "static", ...meta },
    };
  } catch {
    return null;
  }
}
