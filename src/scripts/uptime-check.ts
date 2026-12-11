/**
 * Scheduled uptime check (#25), run by .github/workflows/uptime.yml. Probes
 * the Fly apps and opens / closes `uptime-alert` issues via
 * src/alerts/github-issues.ts. Without GITHUB_TOKEN + GITHUB_REPOSITORY it
 * only prints results (handy locally: `npm run build && node dist/scripts/uptime-check.js`).
 */
import { checkHttpStatus, checkIdlingFlyApp, checkVolumeSnapshots, checkVolumeUsage, withRetries } from "../alerts/checks.js";
import { syncAlertIssues, type CheckResult } from "../alerts/github-issues.js";

const env = process.env;
const MCP_URL = env.MCP_URL ?? "https://factorio-mcp-server.fly.dev";
const COMPANION_APP = env.COMPANION_APP ?? "factorio-companion";
const ATTEMPTS = Number(env.UPTIME_ATTEMPTS ?? 3);
const RETRY_DELAY_MS = Number(env.UPTIME_RETRY_DELAY_MS ?? 30_000);
// Saves volume (#13). 80% of 1 GB leaves ~195 MiB free: room for a few more saves
// while someone grows the volume. Snapshots are daily (~03:55 UTC), so 36h
// means one missed snapshot plus slack for a late one.
const SAVES_VOLUME = env.SAVES_VOLUME ?? "factorio_data";
const VOLUME_MAX_USED = Number(env.VOLUME_MAX_USED ?? 0.8);
const SNAPSHOT_MAX_AGE_HOURS = Number(env.SNAPSHOT_MAX_AGE_HOURS ?? 36);

const checks: (() => Promise<CheckResult | null>)[] = [
  () => checkHttpStatus({ key: "mcp-health", name: "factorio-mcp-server /health", url: `${MCP_URL}/health`, expectStatus: 200 }),
  // Unauthenticated, so 401 means Express + the OAuth guard are up; /health
  // alone wouldn't notice the /mcp route itself being broken.
  () =>
    checkHttpStatus({
      key: "mcp-endpoint",
      name: "factorio-mcp-server /mcp",
      url: `${MCP_URL}/mcp`,
      method: "POST",
      expectStatus: 401,
    }),
  () =>
    checkIdlingFlyApp({
      key: "companion",
      name: `${COMPANION_APP} (game server)`,
      app: COMPANION_APP,
      statusUrl: `https://${COMPANION_APP}.fly.dev/status`,
      flyToken: env.FLY_READONLY_TOKEN,
    }),
  () =>
    checkVolumeUsage({
      key: "saves-volume-usage",
      name: `${COMPANION_APP} saves volume`,
      app: COMPANION_APP,
      volumeName: SAVES_VOLUME,
      flyToken: env.FLY_READONLY_TOKEN,
      maxUsedFraction: VOLUME_MAX_USED,
    }),
  () =>
    checkVolumeSnapshots({
      key: "saves-volume-snapshots",
      name: `${COMPANION_APP} saves volume snapshots`,
      app: COMPANION_APP,
      volumeName: SAVES_VOLUME,
      flyToken: env.FLY_READONLY_TOKEN,
      maxAgeHours: SNAPSHOT_MAX_AGE_HOURS,
    }),
];

const settled = await Promise.all(checks.map((check) => withRetries(check, ATTEMPTS, RETRY_DELAY_MS)));
const results = settled.filter((r): r is CheckResult => r !== null);
if (!env.FLY_READONLY_TOKEN) console.log("Fly checks skipped: FLY_READONLY_TOKEN not set");
else if (results.length < checks.length) console.log("saves volume usage skipped: companion stopped, so Fly reports no disk stats");
for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.key}: ${r.detail}`);

if (env.GITHUB_TOKEN && env.GITHUB_REPOSITORY) {
  const actions = await syncAlertIssues(results, {
    repo: env.GITHUB_REPOSITORY,
    token: env.GITHUB_TOKEN,
    assignee: env.ALERT_ASSIGNEE || undefined,
    log: console.log,
  });
  console.log(JSON.stringify(actions));
} else {
  console.log("GITHUB_TOKEN/GITHUB_REPOSITORY not set: not touching issues");
}
