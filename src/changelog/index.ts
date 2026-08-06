import { fetchCachedText } from "../http-cache.js";
import { parseChangelog } from "./parse.js";
import type { ChangelogEntry } from "./types.js";

const CHANGELOG_URL = "https://raw.githubusercontent.com/wube/factorio-data/master/changelog.txt";
const DEFAULT_LIMIT = 100;

function compareVersions(a: string, b: string): number {
  const partsA = a.split(".").map(Number);
  const partsB = b.split(".").map(Number);
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export interface SearchChangelogOptions {
  /** Only entries from this version or newer, e.g. "2.0.0". */
  sinceVersion?: string;
  /** Exact (case-insensitive) category match, e.g. "Modding". */
  category?: string;
  /** Caps result count. Default 100. */
  limit?: number;
}

export interface SearchChangelogResult {
  entries: ChangelogEntry[];
  truncated: boolean;
}

/**
 * Case-insensitive substring search over every Factorio changelog entry
 * ever published (fetched live from wube/factorio-data, cached with a
 * conditional GET — never vendored/pinned, unlike the data.raw snapshot,
 * since changelog history has no reason to be locked to one version).
 * Entries come back newest-version-first, matching the source file's order.
 */
export async function searchChangelog(query: string, options: SearchChangelogOptions = {}): Promise<SearchChangelogResult> {
  const { data: text } = await fetchCachedText(CHANGELOG_URL, "changelog/changelog.txt");
  const allEntries = parseChangelog(text);

  const needle = query.toLowerCase();
  let matches = allEntries.filter((entry) => entry.text.toLowerCase().includes(needle));

  if (options.sinceVersion) {
    matches = matches.filter((entry) => compareVersions(entry.version, options.sinceVersion!) >= 0);
  }
  if (options.category) {
    const wanted = options.category.toLowerCase();
    matches = matches.filter((entry) => entry.category.toLowerCase() === wanted);
  }

  const limit = options.limit ?? DEFAULT_LIMIT;
  const truncated = matches.length > limit;
  return { entries: matches.slice(0, limit), truncated };
}
