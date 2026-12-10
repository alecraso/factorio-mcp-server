import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHttpStatus, checkIdlingFlyApp, flyAuthorization, withRetries } from "./checks.js";
import type { CheckResult } from "./github-issues.js";

function routes(table: Record<string, () => Response>) {
  const requested: string[] = [];
  const fetchImpl = (async (url: string) => {
    requested.push(url);
    const handler = table[url];
    if (!handler) throw new Error(`unexpected fetch ${url}`);
    return handler();
  }) as typeof fetch;
  return { requested, fetchImpl };
}

const MACHINES = "https://api.machines.dev/v1/apps/game/machines";
const STATUS = "https://game.fly.dev/status";
const companion = (fetchImpl: typeof fetch, flyToken: string | undefined = "tok") =>
  checkIdlingFlyApp({ key: "companion", name: "game", app: "game", statusUrl: STATUS, flyToken }, { fetchImpl });
const machines = (...states: string[]) => () =>
  new Response(JSON.stringify(states.map((state, i) => ({ id: `m${i}`, state }))), { status: 200 });

test("checkHttpStatus passes on the expected status and fails on any other", async () => {
  const { fetchImpl } = routes({ "https://x/health": () => new Response("ok", { status: 200 }) });
  const ok = await checkHttpStatus({ key: "h", name: "h", url: "https://x/health", expectStatus: 200 }, { fetchImpl });
  assert.equal(ok.ok, true);
  const bad = await checkHttpStatus({ key: "h", name: "h", url: "https://x/health", expectStatus: 401 }, { fetchImpl });
  assert.equal(bad.ok, false);
  assert.match(bad.detail, /returned 200 \(expected 401\)/);
});

test("checkHttpStatus reports a network error as a failure", async () => {
  const { fetchImpl } = routes({});
  const r = await checkHttpStatus({ key: "h", name: "h", url: "https://x/nope", expectStatus: 200 }, { fetchImpl });
  assert.equal(r.ok, false);
  assert.match(r.detail, /failed: unexpected fetch/);
});

test("companion check is skipped without a Fly token", async () => {
  const { fetchImpl, requested } = routes({});
  assert.equal(await companion(fetchImpl, ""), null);
  assert.deepEqual(requested, []);
});

test("a stopped companion Machine is fine and is never probed over HTTP (that would wake it)", async () => {
  const { fetchImpl, requested } = routes({ [MACHINES]: machines("stopped") });
  const r = await companion(fetchImpl);
  assert.equal(r?.ok, true);
  assert.deepEqual(requested, [MACHINES]);
});

test("a started companion Machine is probed at /status", async () => {
  const { fetchImpl, requested } = routes({
    [MACHINES]: machines("started"),
    [STATUS]: () => new Response('{"state":"ready"}', { status: 200 }),
  });
  assert.equal((await companion(fetchImpl))?.ok, true);
  assert.deepEqual(requested, [MACHINES, STATUS]);
});

test("a started companion Machine whose /status fails is down", async () => {
  const { fetchImpl } = routes({ [MACHINES]: machines("started"), [STATUS]: () => new Response("", { status: 502 }) });
  const r = await companion(fetchImpl);
  assert.equal(r?.ok, false);
  assert.match(String(r?.detail), /returned 502/);
});

test("a failed companion Machine, or none at all, is down", async () => {
  assert.equal((await companion(routes({ [MACHINES]: machines("failed") }).fetchImpl))?.ok, false);
  assert.equal((await companion(routes({ [MACHINES]: machines() }).fetchImpl))?.ok, false);
});

test("a rejected Fly token alerts rather than passing silently", async () => {
  const r = await companion(routes({ [MACHINES]: () => new Response("unauthorized", { status: 401 }) }).fetchImpl);
  assert.equal(r?.ok, false);
  assert.match(String(r?.detail), /returned 401/);
});

test("withRetries stops at the first pass and reports the last failure otherwise", async () => {
  const fail: CheckResult = { key: "k", name: "k", ok: false, detail: "down" };
  const pass: CheckResult = { ...fail, ok: true, detail: "up" };
  const noSleep = async () => {};

  const sequence = [fail, pass, fail];
  let runs = 0;
  const recovered = await withRetries(async () => sequence[runs++], 3, 1000, noSleep);
  assert.equal(recovered?.ok, true);
  assert.equal(runs, 2);

  const stillDown = await withRetries(async () => fail, 3, 30_000, noSleep);
  assert.equal(stillDown?.ok, false);
  assert.match(String(stillDown?.detail), /failed 3 attempts, 30s apart/);
});

test("flyAuthorization keeps a token's own FlyV1 scheme and prefixes a bare one with Bearer", () => {
  assert.equal(flyAuthorization("FlyV1 fm2_abc,fm2_def"), "FlyV1 fm2_abc,fm2_def");
  assert.equal(flyAuthorization("fo1_abc\n"), "Bearer fo1_abc");
});
