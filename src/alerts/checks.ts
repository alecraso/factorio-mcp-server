import type { CheckResult } from "./github-issues.js";

export interface CheckContext {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

async function timedFetch(url: string, init: RequestInit, ctx: CheckContext): Promise<Response> {
  const doFetch = ctx.fetchImpl ?? fetch;
  return doFetch(url, { ...init, signal: AbortSignal.timeout(ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS) });
}

const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** GET/POST a URL and expect an exact status. */
export async function checkHttpStatus(
  spec: { key: string; name: string; url: string; method?: string; expectStatus: number },
  ctx: CheckContext = {},
): Promise<CheckResult> {
  const method = spec.method ?? "GET";
  try {
    const res = await timedFetch(
      spec.url,
      method === "POST" ? { method, headers: { "content-type": "application/json" }, body: "{}" } : { method },
      ctx,
    );
    const ok = res.status === spec.expectStatus;
    return {
      key: spec.key,
      name: spec.name,
      ok,
      detail: `\`${method} ${spec.url}\` returned ${res.status} (expected ${spec.expectStatus}).`,
    };
  } catch (err) {
    return { key: spec.key, name: spec.name, ok: false, detail: `\`${method} ${spec.url}\` failed: ${describeError(err)}` };
  }
}

// Fly Machine states that mean "deliberately not running" or "on its way
// somewhere": not an outage. Anything outside these plus "started" is.
const IDLE_OR_TRANSIENT_STATES = new Set(["stopped", "suspended", "created", "starting", "stopping", "replacing", "updating"]);

// `fly tokens create` prints tokens with their scheme ("FlyV1 fm2_..."); older
// `fly auth token` output is bare and goes out as a Bearer token.
export const flyAuthorization = (token: string): string => (/^\S+ \S/.test(token.trim()) ? token.trim() : `Bearer ${token.trim()}`);

/**
 * The companion (game server + bridge) stops its own Machine after 15 idle
 * minutes, and Fly's proxy starts it again on any HTTP request — so probing
 * its wake page on a schedule would keep the game server running forever.
 * Instead read the Machine's state from the Machines API (which never wakes
 * it), and only probe `/status` when it's already started.
 *
 * Returns null (skipped) when no Fly token is configured.
 */
export async function checkIdlingFlyApp(
  spec: { key: string; name: string; app: string; statusUrl: string; flyToken: string | undefined },
  ctx: CheckContext = {},
): Promise<CheckResult | null> {
  if (!spec.flyToken) return null;
  const result = (ok: boolean, detail: string): CheckResult => ({ key: spec.key, name: spec.name, ok, detail });

  let machines: { id: string; state: string }[];
  try {
    const res = await timedFetch(
      `https://api.machines.dev/v1/apps/${spec.app}/machines`,
      { headers: { authorization: flyAuthorization(spec.flyToken) } },
      ctx,
    );
    if (!res.ok) {
      // A bad token is our problem, not an outage of the app, but it still
      // needs a person — so it alerts like one.
      return result(false, `Fly Machines API for \`${spec.app}\` returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    machines = (await res.json()) as { id: string; state: string }[];
  } catch (err) {
    return result(false, `Fly Machines API for \`${spec.app}\` failed: ${describeError(err)}`);
  }

  if (machines.length === 0) return result(false, `\`${spec.app}\` has no Machines.`);
  const states = machines.map((m) => `${m.id}: ${m.state}`).join(", ");
  const bad = machines.filter((m) => m.state !== "started" && !IDLE_OR_TRANSIENT_STATES.has(m.state));
  if (bad.length) return result(false, `Machine state(s) not started or idle — ${states}.`);
  if (!machines.some((m) => m.state === "started")) return result(true, `Idle (${states}); not probed so it stays asleep.`);

  try {
    const res = await timedFetch(spec.statusUrl, {}, ctx);
    if (res.status !== 200) return result(false, `Machine running (${states}) but \`GET ${spec.statusUrl}\` returned ${res.status}.`);
    return result(true, `Running (${states}); \`GET ${spec.statusUrl}\` → 200 ${(await res.text()).slice(0, 200)}`);
  } catch (err) {
    return result(false, `Machine running (${states}) but \`GET ${spec.statusUrl}\` failed: ${describeError(err)}`);
  }
}

/**
 * Re-run a check until it passes or attempts run out, so one dropped request
 * doesn't page anyone. Returns the last result (or null if skipped).
 */
export async function withRetries(
  run: () => Promise<CheckResult | null>,
  attempts: number,
  delayMs: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<CheckResult | null> {
  let last: CheckResult | null = null;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(delayMs);
    last = await run();
    if (!last || last.ok) return last;
  }
  if (last && attempts > 1) last = { ...last, detail: `${last.detail} (failed ${attempts} attempts, ${delayMs / 1000}s apart)` };
  return last;
}
