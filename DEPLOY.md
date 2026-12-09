# Deploying (HTTP transport)

Runbook for the real, durable deployment (#17) that replaces the provisional
Tailscale-Funnel-off-a-Mac setup used to first prove out the OAuth/HTTP
transport. Host is Fly.io: persistent process (required — see below), cheap
always-on, no cold-start concerns.

## Why not scale-to-zero

`PublicAutoApproveOAuthProvider` (`src/oauth-provider.ts`) persists
registered clients/tokens to SQLite on a mounted volume (#18) — restarts and
redeploys no longer force re-auth. It's still not scale-to-zero, though:
`fly.toml` sets `min_machines_running = 1` / `auto_stop_machines = false`
because a Fly Volume attaches to exactly one machine, and this app was never
set up to replicate across machines.

## One-time setup

```bash
flyctl auth login
fly launch --no-deploy   # detects the Dockerfile, may prompt to rename the app if "factorio-mcp-server" is taken, or edit fly.toml directly
fly volumes create factorio_mcp_data --region iad --size 1 --app <your-app>   # persistent OAuth store (#18) — must exist before first deploy
```

Then set the public URL Fly assigns (or your own custom domain, once
attached via `fly certs add`):

```bash
fly secrets set MCP_PUBLIC_URL=https://<your-app>.fly.dev
```

`MCP_PUBLIC_URL` must be the real externally-reachable HTTPS origin —
OAuth metadata and redirect URIs are advertised from it directly.

## Deploy

```bash
fly deploy
```

## Environment variables

| Variable          | Required in http mode | Notes                                                                 |
| ------------------ | ---------------------- | ---------------------------------------------------------------------- |
| `MCP_TRANSPORT`    | yes (`http`)            | Set in `fly.toml`'s `Dockerfile ENV`; no need to set again as a secret. |
| `PORT`             | no (default `8787`)     | Set in `fly.toml` `[env]`; must match `internal_port`.                  |
| `MCP_PUBLIC_URL`   | yes                     | Set via `fly secrets set` post-launch — see above.                     |
| `OAUTH_DB_PATH`    | no (default `./data/oauth.db`) | Set to `/data/oauth.db` in `fly.toml` `[env]`, matching the mounted volume. Use `:memory:` for ephemeral (e.g. tests). |
| `FACTORIO_BINARY_PATH` | no                  | Not applicable on a hosted instance — no local install; the vendored static snapshot (#15) serves all data tools instead. |
| `HONEYCOMB_API_KEY` | no                  | Enables OpenTelemetry tracing (#30) — unset means zero tracing overhead, no attempted export. Set via `fly secrets set`, same as `MCP_PUBLIC_URL`. |
| `HONEYCOMB_API_ENDPOINT` | no (default `https://api.honeycomb.io`) | Set to `https://api.eu1.honeycomb.io` if using Honeycomb's EU instance. |
| `OTEL_SERVICE_NAME` | no (default `factorio-mcp-server`) | Service name traces are reported under in Honeycomb. |

## Tracing (optional)

Distributed tracing via [Honeycomb](https://www.honeycomb.io/) — per-tool-call
spans (name, success/failure, `source.kind`) plus auto-instrumented
HTTP/Express spans (#30). Disabled unless `HONEYCOMB_API_KEY` is set:

```bash
fly secrets set HONEYCOMB_API_KEY=<your-key> OTEL_SERVICE_NAME=factorio-mcp-server
```

Then exercise a tool against the live instance and confirm spans show up in
the Honeycomb UI.

## Verifying after deploy

```bash
curl https://<your-app>.fly.dev/health
```

Then add it as a remote connector in Claude and confirm the OAuth flow
completes and a data tool (e.g. `lookup_recipe`) returns
`source.kind: "static"`.

## Uptime alerting

`.github/workflows/uptime.yml` runs `src/scripts/uptime-check.ts` about every
10 minutes (GitHub delays scheduled runs under load, so expect 10–20 min to
detect an outage). A check must fail 3 times, 30 s apart, before it alerts.
On failure it opens one issue per check, labelled `uptime-alert` and assigned
to the repo owner, which reaches them as a GitHub notification (email, and push
if the GitHub mobile app is installed). When the check passes again it
comments on the issue and closes it. Further failures of a check that already
has an open issue stay silent.

| Check | Passes when |
| --- | --- |
| `mcp-health` | `GET https://factorio-mcp-server.fly.dev/health` → 200 |
| `mcp-endpoint` | unauthenticated `POST /mcp` → 401 (Express and the OAuth guard are up) |
| `companion` | the `factorio-companion` Machine is stopped or idle, **or** it is started and `GET /status` → 200 |
| `saves-volume-usage` | the `factorio_data` volume's filesystem is under 80% full (`VOLUME_MAX_USED`) |
| `saves-volume-snapshots` | the newest `factorio_data` snapshot didn't fail, and a completed one is under 36h old (`SNAPSHOT_MAX_AGE_HOURS`) |

The two saves-volume checks (#13) read the Fly volumes API too, so they
never wake the game server either. Fly reports a volume's disk usage only
while its Machine runs (the block counts read 0 when it's stopped), so the
usage check runs while the companion is started and is skipped otherwise,
leaving any open alert open. Saves only grow while the game runs, so this
misses only a session shorter than one check (~10 minutes). Snapshots are
taken daily (about 03:55 UTC) whether or not the Machine runs, so 36h means
one missed snapshot plus slack. If usage alerts, grow the volume with
`fly volumes extend <vol> -s 2 -a factorio-companion` or delete old saves.

The companion is never probed over HTTP while it's stopped. Fly's proxy
starts the Machine for any request, so a scheduled probe would keep the game
server running around the clock. The check reads the Machine's state from the
Fly Machines API instead. It is skipped until a read-only token is
configured:

```bash
# "personal" is the org that owns factorio-companion. The token includes its
# "FlyV1 " prefix; piping it in keeps the whole string and keeps it off screen.
fly tokens create readonly --org personal --name github-uptime --expiry 8760h \
  | gh secret set FLY_READONLY_TOKEN -R alecraso/factorio-mcp-server
```

When the token expires after a year, the companion check opens an alert
quoting the Fly API's 401. Run the same command again to renew it.

To test: run the workflow manually (Actions → Uptime → Run workflow), or run
`npm run build && node dist/scripts/uptime-check.js` locally. Without
`GITHUB_TOKEN` it only prints results. `MCP_URL=https://factorio-mcp-server.fly.dev/nope`
forces a failure.

Caveats: GitHub disables scheduled workflows in a public repo after 60 days
without a commit (it emails a warning first). If the check itself crashes,
for example because of a GitHub API error, the run fails, and GitHub emails
whoever last edited the cron. New checks return a `CheckResult` and go through `syncAlertIssues` in
`src/alerts/github-issues.ts`.
