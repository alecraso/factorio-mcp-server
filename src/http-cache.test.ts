import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchCachedJson, fetchCachedText } from "./http-cache.js";

let cacheHome: string;
let originalXdgCacheHome: string | undefined;

beforeEach(async () => {
  originalXdgCacheHome = process.env.XDG_CACHE_HOME;
  cacheHome = await mkdtemp(join(tmpdir(), "factorio-mcp-cache-test-"));
  process.env.XDG_CACHE_HOME = cacheHome;
});

afterEach(async () => {
  mock.restoreAll();
  process.env.XDG_CACHE_HOME = originalXdgCacheHome;
  await rm(cacheHome, { recursive: true, force: true });
});

function fakeResponse(status: number, body: string, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 304 ? "Not Modified" : "OK",
    headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
    text: async () => body,
  } as unknown as Response;
}

test("cold fetch returns the data and persists an ETag for next time", async () => {
  mock.method(globalThis, "fetch", async () =>
    fakeResponse(200, JSON.stringify({ hello: "world" }), { etag: '"abc123"' }),
  );

  const result = await fetchCachedJson<{ hello: string }>("https://example.com/doc.json", "doc.json");

  assert.equal(result.fromCache, false);
  assert.deepEqual(result.data, { hello: "world" });
  assert.equal(result.meta.etag, '"abc123"');
});

test("warm fetch sends If-None-Match and reuses the cached body on 304", async () => {
  mock.method(globalThis, "fetch", async () =>
    fakeResponse(200, JSON.stringify({ hello: "world" }), { etag: '"abc123"' }),
  );
  await fetchCachedJson<{ hello: string }>("https://example.com/doc.json", "doc.json");
  mock.restoreAll();

  let sentIfNoneMatch: string | undefined;
  mock.method(globalThis, "fetch", async (_url: string | URL, init?: RequestInit) => {
    sentIfNoneMatch = (init?.headers as Record<string, string> | undefined)?.["If-None-Match"];
    return fakeResponse(304, "");
  });

  const result = await fetchCachedJson<{ hello: string }>("https://example.com/doc.json", "doc.json");

  assert.equal(sentIfNoneMatch, '"abc123"');
  assert.equal(result.fromCache, true);
  assert.deepEqual(result.data, { hello: "world" });
});

test("falls back to the cached body if a later fetch fails outright", async () => {
  mock.method(globalThis, "fetch", async () =>
    fakeResponse(200, JSON.stringify({ hello: "world" }), { etag: '"abc123"' }),
  );
  await fetchCachedJson<{ hello: string }>("https://example.com/doc.json", "doc.json");
  mock.restoreAll();

  mock.method(globalThis, "fetch", async () => {
    throw new Error("network is down");
  });

  const result = await fetchCachedJson<{ hello: string }>("https://example.com/doc.json", "doc.json");

  assert.equal(result.fromCache, true);
  assert.deepEqual(result.data, { hello: "world" });
});

test("fetchCachedText round-trips plain (non-JSON) text and namespaces cacheName as a subdirectory", async () => {
  mock.method(globalThis, "fetch", async () => fakeResponse(200, "plain text body", { etag: '"xyz"' }));

  const result = await fetchCachedText("https://example.com/changelog.txt", "changelog/changelog.txt");

  assert.equal(result.fromCache, false);
  assert.equal(result.data, "plain text body");
});
