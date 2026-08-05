import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DataRawResult, LocaleData, ModRef } from "./types.js";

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

async function readCachedJson<T>(key: string, filename: string): Promise<T | null> {
  try {
    const raw = await readFile(join(cacheRoot(), key, filename), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function writeCachedJson(key: string, filename: string, data: unknown): Promise<void> {
  const dir = join(cacheRoot(), key);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, filename), JSON.stringify(data));
}

export async function readCachedDump(key: string): Promise<DataRawResult | null> {
  return readCachedJson<DataRawResult>(key, "dump.json");
}

export async function writeCachedDump(key: string, result: DataRawResult): Promise<void> {
  return writeCachedJson(key, "dump.json", result);
}

export async function readCachedLocale(key: string): Promise<LocaleData | null> {
  return readCachedJson<LocaleData>(key, "locale.json");
}

export async function writeCachedLocale(key: string, locale: LocaleData): Promise<void> {
  return writeCachedJson(key, "locale.json", locale);
}
