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

interface FlyVolume {
  id: string;
  name: string;
  blocks: number;
  block_size: number;
  blocks_avail: number;
}

interface FlyVolumeSnapshot {
  id: string;
  created_at: string;
  status: string;
}

type VolumeSpec = { key: string; name: string; app: string; volumeName: string; flyToken: string | undefined };

/** GET a Machines API path as JSON, or a failure message for the check to report. */
async function flyGet<T>(path: string, flyToken: string, ctx: CheckContext): Promise<{ data: T } | { error: string }> {
  const url = `https://api.machines.dev/v1${path}`;
  try {
    const res = await timedFetch(url, { headers: { authorization: flyAuthorization(flyToken) } }, ctx);
    if (!res.ok) return { error: `Fly Machines API \`GET ${path}\` returned ${res.status}: ${(await res.text()).slice(0, 300)}` };
    return { data: (await res.json()) as T };
  } catch (err) {
    return { error: `Fly Machines API \`GET ${path}\` failed: ${describeError(err)}` };
  }
}

async function findVolume(spec: VolumeSpec, ctx: CheckContext): Promise<{ volume: FlyVolume } | { error: string }> {
  const got = await flyGet<FlyVolume[]>(`/apps/${spec.app}/volumes`, spec.flyToken!, ctx);
  if ("error" in got) return got;
  const volume = got.data.find((v) => v.name === spec.volumeName);
  return volume ? { volume } : { error: `\`${spec.app}\` has no volume named \`${spec.volumeName}\`.` };
}

const mib = (bytes: number): string => `${Math.round(bytes / 2 ** 20)} MiB`;

/**
 * How full the saves volume's filesystem is (#13). The volumes endpoint
 * reports ext4 block counts, but only while the attached Machine runs — they
 * read 0 when it's stopped — so a stopped companion is skipped (null), which
 * also leaves any open alert open until the next reading. Saves only grow
 * while the game runs, and this runs every ~10 minutes, so the stopped
 * stretches hide nothing; a session shorter than one run can be missed.
 *
 * Uses `blocks_avail` (what a non-root process can still write; ext4 keeps
 * ~5% for root), not `bytes_used`, which counts blocks ever written on the
 * host and stays high after saves are deleted.
 */
export async function checkVolumeUsage(
  spec: VolumeSpec & { maxUsedFraction: number },
  ctx: CheckContext = {},
): Promise<CheckResult | null> {
  if (!spec.flyToken) return null;
  const result = (ok: boolean, detail: string): CheckResult => ({ key: spec.key, name: spec.name, ok, detail, headline: "Nearly full" });

  const found = await findVolume(spec, ctx);
  if ("error" in found) return result(false, found.error);
  const { blocks, block_size, blocks_avail } = found.volume;
  if (!blocks || !block_size) return null;

  const total = blocks * block_size;
  const used = (blocks - blocks_avail) * block_size;
  const fraction = used / total;
  const pct = (f: number) => `${Math.round(f * 100)}%`;
  const detail = `\`${spec.volumeName}\` is ${pct(fraction)} full (${mib(used)} of ${mib(total)}; alert at ${pct(spec.maxUsedFraction)}).`;
  return result(fraction < spec.maxUsedFraction, detail);
}

// Statuses a snapshot can end in that mean it didn't happen. Anything else
// that isn't "created" (done) is taken as still in progress.
const FAILED_SNAPSHOT_STATUSES = new Set(["failed", "error", "errored"]);

/**
 * The saves volume's daily snapshots (#13): alerts when the newest one
 * failed, or when the newest completed one is older than `maxAgeHours`. Fly
 * snapshots a volume daily whether or not its Machine runs, so this works
 * with the companion stopped and never wakes it.
 */
export async function checkVolumeSnapshots(
  spec: VolumeSpec & { maxAgeHours: number },
  ctx: CheckContext = {},
  now: number = Date.now(),
): Promise<CheckResult | null> {
  if (!spec.flyToken) return null;
  const result = (ok: boolean, detail: string): CheckResult => ({ key: spec.key, name: spec.name, ok, detail, headline: "Snapshots failing" });

  const found = await findVolume(spec, ctx);
  if ("error" in found) return result(false, found.error);
  const got = await flyGet<FlyVolumeSnapshot[]>(`/apps/${spec.app}/volumes/${found.volume.id}/snapshots`, spec.flyToken, ctx);
  if ("error" in got) return result(false, got.error);

  const byNewest = [...got.data].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const newest = byNewest[0];
  if (newest && FAILED_SNAPSHOT_STATUSES.has(newest.status)) {
    return result(false, `Newest snapshot of \`${spec.volumeName}\` (${newest.id}, ${newest.created_at}) has status \`${newest.status}\`.`);
  }
  const good = byNewest.find((s) => s.status === "created");
  if (!good) return result(false, `\`${spec.volumeName}\` has no completed snapshots (${byNewest.length} listed).`);
  const ageHours = (now - Date.parse(good.created_at)) / 3_600_000;
  const detail = `Newest completed snapshot of \`${spec.volumeName}\` is ${good.id} from ${good.created_at} (${ageHours.toFixed(1)}h ago; alert after ${spec.maxAgeHours}h).`;
  return result(ageHours <= spec.maxAgeHours, detail);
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
