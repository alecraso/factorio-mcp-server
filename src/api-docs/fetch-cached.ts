import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

interface CacheMeta {
  etag?: string;
  lastModified?: string;
  fetchedAt: string;
}

function cacheDir(): string {
  const base = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  return join(base, "factorio-mcp-server", "api-docs");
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
 * Fetches a JSON URL with an ETag/Last-Modified conditional GET, falling
 * back to the on-disk cached body on a 304 (or, best-effort, if the fetch
 * itself fails and a cached copy exists at all).
 */
export async function fetchCachedJson<T>(url: string, cacheName: string): Promise<FetchCachedResult<T>> {
  const dir = cacheDir();
  await mkdir(dir, { recursive: true });
  const bodyPath = join(dir, cacheName);

  const priorMeta = await readMeta(bodyPath);
  const headers: Record<string, string> = {};
  if (priorMeta?.etag) headers["If-None-Match"] = priorMeta.etag;
  if (priorMeta?.lastModified) headers["If-Modified-Since"] = priorMeta.lastModified;

  let response: Response;
  try {
    response = await fetch(url, { headers });
  } catch (err) {
    if (priorMeta) {
      const cached = JSON.parse(await readFile(bodyPath, "utf8")) as T;
      return { data: cached, fromCache: true, meta: priorMeta };
    }
    throw err;
  }

  if (response.status === 304 && priorMeta) {
    const cached = JSON.parse(await readFile(bodyPath, "utf8")) as T;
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

  return { data: JSON.parse(text) as T, fromCache: false, meta };
}
