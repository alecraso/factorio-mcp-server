const BASE_URL = "https://mods.factorio.com";

export interface ListModsOptions {
  /**
   * Best-effort client-side filter (case-insensitive substring match against
   * name/title/summary), applied only to the fetched page's results — not a
   * real search across the full catalog. The portal's actual relevance-ranked
   * search (POST /api/search) requires an authenticated factorio.com account
   * (confirmed: it 400s with "Missing data for required field" for username
   * and token when called anonymously), which is out of scope for read-only
   * browsing. Pass a larger pageSize for a better chance of a match.
   */
  query?: string;
  /** Best-effort client-side filter on each result's `category` field, same caveat as `query`. */
  category?: string;
  namelist?: string[];
  hideDeprecated?: boolean;
  factorioVersion?: string;
  sort?: "name" | "created_at" | "updated_at";
  sortOrder?: "asc" | "desc";
  page?: number;
  pageSize?: number | "max";
}

export interface ListModsResult {
  pagination: unknown;
  results: Record<string, unknown>[];
  filtered: boolean;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Fetching ${url} failed: ${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<T>;
}

function matchesQuery(mod: Record<string, unknown>, query: string): boolean {
  const needle = query.toLowerCase();
  return ["name", "title", "summary"].some((key) => {
    const value = mod[key];
    return typeof value === "string" && value.toLowerCase().includes(needle);
  });
}

export async function listMods(options: ListModsOptions = {}): Promise<ListModsResult> {
  const params = new URLSearchParams();
  if (options.hideDeprecated !== undefined) params.set("hide_deprecated", String(options.hideDeprecated));
  if (options.page !== undefined) params.set("page", String(options.page));
  if (options.pageSize !== undefined) params.set("page_size", String(options.pageSize));
  if (options.sort) params.set("sort", options.sort);
  if (options.sortOrder) params.set("sort_order", options.sortOrder);
  if (options.factorioVersion) params.set("version", options.factorioVersion);
  for (const name of options.namelist ?? []) params.append("namelist", name);

  const { pagination, results } = await fetchJson<{
    pagination: unknown;
    results: Record<string, unknown>[];
  }>(`${BASE_URL}/api/mods?${params.toString()}`);

  let filteredResults = results;
  const filtered = Boolean(options.query || options.category);
  if (options.category) {
    filteredResults = filteredResults.filter((m) => m.category === options.category);
  }
  if (options.query) {
    filteredResults = filteredResults.filter((m) => matchesQuery(m, options.query!));
  }

  return { pagination, results: filteredResults, filtered };
}

export async function getMod(name: string, full = false): Promise<Record<string, unknown>> {
  const path = full ? `/api/mods/${encodeURIComponent(name)}/full` : `/api/mods/${encodeURIComponent(name)}`;
  return fetchJson<Record<string, unknown>>(`${BASE_URL}${path}`);
}
