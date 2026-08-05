import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DataRawResult, ModRef } from "./types.js";

function cacheRoot(): string {
  const base = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  return join(base, "factorio-mcp-server", "dumps");
}

function modsHash(mods: ModRef[]): string {
  const normalized = [...mods]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((m) => `${m.name}@${m.version}`)
    .join(",");
  return createHash("sha1").update(normalized).digest("hex").slice(0, 12);
}

export function cacheKey(factorioVersion: string, mods: ModRef[]): string {
  return `${factorioVersion}__${modsHash(mods)}`;
}

export async function readCachedDump(key: string): Promise<DataRawResult | null> {
  try {
    const raw = await readFile(join(cacheRoot(), key, "dump.json"), "utf8");
    return JSON.parse(raw) as DataRawResult;
  } catch {
    return null;
  }
}

export async function writeCachedDump(key: string, result: DataRawResult): Promise<void> {
  const dir = join(cacheRoot(), key);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "dump.json"), JSON.stringify(result));
}
