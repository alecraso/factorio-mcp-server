import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fetchBlueprintFromUrl } from "./sources.js";

function fakeResponse(body: string, ok = true): Response {
  return { ok, status: ok ? 200 : 404, statusText: ok ? "OK" : "Not Found", text: async () => body } as Response;
}

afterEach(() => {
  mock.restoreAll();
});

test("factorioprints: resolves the id from /view/<id> and hits the Firebase REST endpoint", async () => {
  const calls: string[] = [];
  mock.method(globalThis, "fetch", async (url: string | URL) => {
    calls.push(String(url));
    return fakeResponse(JSON.stringify({ blueprintString: "0deadbeef" }));
  });

  const result = await fetchBlueprintFromUrl("https://factorioprints.com/view/abc123");

  assert.equal(result.site, "factorioprints");
  assert.equal(result.blueprintString, "0deadbeef");
  assert.equal(calls.length, 1);
  assert.match(calls[0], /facorio-blueprints\.firebaseio\.com\/blueprints\/abc123\.json$/);
});

test("factorioprints: missing blueprintString on the record is a clear error", async () => {
  mock.method(globalThis, "fetch", async () => fakeResponse(JSON.stringify({ title: "no string here" })));

  await assert.rejects(
    () => fetchBlueprintFromUrl("https://factorioprints.com/view/abc123"),
    /No blueprint found on factorioprints/,
  );
});

test("factoriobin: scrapes the cdn permalink off the post page, then fetches it", async () => {
  const calls: string[] = [];
  mock.method(globalThis, "fetch", async (url: string | URL) => {
    calls.push(String(url));
    if (calls.length === 1) {
      return fakeResponse(
        `<a href="https://cdn.factoriobin.com/perma/bp/d/e/demo-xyz/fbin-demo-0.txt">View</a>`,
      );
    }
    return fakeResponse("0deadbeef");
  });

  const result = await fetchBlueprintFromUrl("https://factoriobin.com/post/demo");

  assert.equal(result.site, "factoriobin");
  assert.equal(result.blueprintString, "0deadbeef");
  assert.equal(calls.length, 2);
  assert.equal(calls[1], "https://cdn.factoriobin.com/perma/bp/d/e/demo-xyz/fbin-demo-0.txt");
});

test("factoriobin: missing permalink on the page is a clear error", async () => {
  mock.method(globalThis, "fetch", async () => fakeResponse("<html>no permalink here</html>"));

  await assert.rejects(
    () => fetchBlueprintFromUrl("https://factoriobin.com/post/demo"),
    /Could not find a blueprint string permalink/,
  );
});

test("unsupported host is rejected without making any request", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => fakeResponse(""));

  await assert.rejects(() => fetchBlueprintFromUrl("https://example.com/foo"), /Unsupported blueprint host/);
  assert.equal(fetchMock.mock.callCount(), 0);
});
