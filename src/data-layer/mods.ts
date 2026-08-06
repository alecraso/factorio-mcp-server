import { readdir, readFile } from "node:fs/promises";
import type { ModRef } from "./types.js";

// These ship inside the game binary itself (no separate zip/folder in the
// mods directory) and always version-lock to the running Factorio version.
export const BUILTIN_MODS = new Set(["base", "elevated-rails", "quality", "recycler", "space-age"]);

interface ModListEntry {
  name: string;
  enabled: boolean;
}

/**
 * Cheaply determines which mods are enabled and at what version, without
 * launching Factorio: reads mod-list.json directly, and for third-party
 * mods resolves the version from their `<name>_<version>.zip` (or unpacked
 * `<name>_<version>/`) filename in the mods directory — that's the same
 * convention the mod portal and the game itself rely on.
 *
 * Used to build a cache key before deciding whether a full `--dump-data`
 * run (several seconds) is actually needed. Best-effort: an unresolvable
 * third-party mod version just falls back to "unknown", which is safe (it
 * only risks an extra cache miss, never a stale hit for a real version bump
 * so long as the packaged filename changed on update, which is standard).
 */
export async function getEnabledModsQuick(modDirectory: string, factorioVersion: string): Promise<ModRef[]> {
  let listRaw: string;
  try {
    listRaw = await readFile(`${modDirectory}/mod-list.json`, "utf8");
  } catch {
    return [];
  }
  const { mods } = JSON.parse(listRaw) as { mods: ModListEntry[] };
  const enabled = mods.filter((m) => m.enabled);

  let dirEntries: string[] = [];
  try {
    dirEntries = await readdir(modDirectory);
  } catch {
    // fall through with version "unknown" for everything non-builtin
  }

  return enabled.map(({ name }) => {
    if (BUILTIN_MODS.has(name)) return { name, version: factorioVersion };
    const match = dirEntries.find((entry) => entry.startsWith(`${name}_`));
    const version = match?.replace(`${name}_`, "").replace(/\.zip$/, "") ?? "unknown";
    return { name, version };
  });
}
