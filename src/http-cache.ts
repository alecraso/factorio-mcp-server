import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

interface CacheMeta {
  etag?: string;
  lastModified?: string;
  fetchedAt: string;
}

function cacheDir(): string {
  const base = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  return join(base, "factorio-mcp-server");
}

async function readMeta(bodyPath: string): Promise<CacheMeta | null> {
  try {
    return JSON.parse(await readFile(`${bodyPath}.meta.json`, "utf8")) as CacheMeta;
  } catch {
    return null;
  }
}

export interface FetchCachedResult<T> {
  data: T;
  fromCache: boolean;
  meta: CacheMeta;
}

/**
 * Fetches a URL with an ETag/Last-Modified conditional GET, falling back to
 * the on-disk cached body on a 304 (or, best-effort, if the fetch itself
 * fails and a cached copy exists at all). `cacheName` may include a
 * subdirectory (e.g. "api-docs/runtime-api.json") to namespace callers
 * sharing this cache.
 */
export async function fetchCachedText(url: string, cacheName: string): Promise<FetchCachedResult<string>> {
  const bodyPath = join(cacheDir(), cacheName);
  await mkdir(dirname(bodyPath), { recursive: true });

  const priorMeta = await readMeta(bodyPath);
  const headers: Record<string, string> = {};
  if (priorMeta?.etag) headers["If-None-Match"] = priorMeta.etag;
  if (priorMeta?.lastModified) headers["If-Modified-Since"] = priorMeta.lastModified;

  let response: Response;
  try {
    response = await fetch(url, { headers });
  } catch (err) {
    if (priorMeta) {
      const cached = await readFile(bodyPath, "utf8");
      return { data: cached, fromCache: true, meta: priorMeta };
    }
    throw err;
  }

  if (response.status === 304 && priorMeta) {
    const cached = await readFile(bodyPath, "utf8");
    return { data: cached, fromCache: true, meta: priorMeta };
  }

  if (!response.ok) {
    throw new Error(`Fetching ${url} failed: ${response.status} ${response.statusText}`);
  }

  const text = await response.text();
  const meta: CacheMeta = {
    etag: response.headers.get("etag") ?? undefined,
    lastModified: response.headers.get("last-modified") ?? undefined,
    fetchedAt: new Date().toISOString(),
  };
  await writeFile(bodyPath, text);
  await writeFile(`${bodyPath}.meta.json`, JSON.stringify(meta));

  return { data: text, fromCache: false, meta };
}

export async function fetchCachedJson<T>(url: string, cacheName: string): Promise<FetchCachedResult<T>> {
  const { data, fromCache, meta } = await fetchCachedText(url, cacheName);
  return { data: JSON.parse(data) as T, fromCache, meta };
}
