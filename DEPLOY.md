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

## Verifying after deploy

```bash
curl https://<your-app>.fly.dev/health
```

Then add it as a remote connector in Claude and confirm the OAuth flow
completes and a data tool (e.g. `lookup_recipe`) returns
`source.kind: "static"`.
