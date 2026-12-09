import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import express, { type Request, type Response } from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { createMcpServer } from "./server.js";
import { PublicAutoApproveOAuthProvider } from "./oauth-provider.js";

// Same static/ dir the data-layer's static fallback reads from (see
// src/data-layer/static-fallback.ts) — resolved relative to the compiled
// file's own location so it works both from dist/ and from the Docker
// runtime image, which COPYs static/ alongside dist/ (see Dockerfile).
const STATIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "static");
const LLMS_TXT = readFileSync(join(STATIC_DIR, "llms.txt"), "utf8");
const HOMEPAGE_HTML = readFileSync(join(STATIC_DIR, "homepage.html"), "utf8");
const SITE_CSS = readFileSync(join(STATIC_DIR, "site.css"), "utf8");

// Generated at build time from README.md by src/scripts/build-docs.ts (#63)
// — a sibling of this compiled file in dist/, not under static/.
const DOCS_HTML = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "docs.html"), "utf8");

export interface StartHttpServerOptions {
  port: number;
  /** MCP endpoint path. Default "/mcp". */
  path?: string;
  /** The externally-reachable HTTPS origin this server is actually served under (e.g. a Tailscale Funnel URL) — required so OAuth metadata/redirects advertise a URL clients can really reach, not localhost. */
  publicUrl: string;
  /** Where the persistent OAuth client/token SQLite store lives — see oauth-provider.ts and #18. Use ":memory:" for ephemeral (e.g. tests). */
  oauthDbPath: string;
}

/**
 * A fresh McpServer + StreamableHTTPServerTransport per request, in
 * stateless mode (no sessionIdGenerator). Every tool re-derives everything
 * it needs from the shared data-layer singletons (which do their own
 * caching) rather than from anything held on the McpServer/transport
 * instance itself, so creating many of these is cheap.
 */
async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const mcpServer = createMcpServer();
  res.on("close", () => {
    void transport.close();
    void mcpServer.close();
  });

  const parsedBody = req.method === "POST" ? (req.body as unknown) : undefined;
  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, parsedBody);
}

/**
 * One structured JSON line per request/response — greppable in `fly logs`
 * without a separate log-shipping setup, appropriately sized for an
 * always-on public service (was a plain console.error text line, added
 * purely to debug the connector-registration flow — see #18).
 */
function logLine(fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ time: new Date().toISOString(), ...fields }));
}

export function startHttpServer(options: StartHttpServerOptions): Server {
  const path = options.path ?? "/mcp";
  const issuerUrl = new URL(options.publicUrl);
  const resourceServerUrl = new URL(path, options.publicUrl);

  const provider = new PublicAutoApproveOAuthProvider(options.oauthDbPath);
  const app = express();
  // We're genuinely behind exactly one reverse proxy hop — Tailscale Funnel
  // previously, Fly.io's fly-proxy now (both terminate TLS and forward
  // directly to this process, no intermediate hops) — trusting `true`
  // (unlimited hops) lets a client spoof X-Forwarded-For and bypass
  // IP-based rate limiting, which express-rate-limit itself flags; `1`
  // trusts only the immediate proxy's header, which is correct for either
  // and also quiets the (otherwise harmless) validation warning. Recheck
  // this if the proxy topology ever changes (e.g. adding a CDN in front).
  app.set("trust proxy", 1);

  // Logs every request that reaches this process at all, regardless of path
  // or how it's ultimately handled — the only way to tell "never arrived"
  // apart from "arrived and got a response neither side logged".
  app.use((req, res, next) => {
    const start = Date.now();
    logLine({
      event: "request",
      method: req.method,
      path: req.originalUrl,
      ip: req.ip,
      origin: req.headers.origin ?? null,
      hasAuth: Boolean(req.headers.authorization),
    });
    res.on("finish", () => {
      logLine({ event: "response", method: req.method, path: req.originalUrl, status: res.statusCode, durationMs: Date.now() - start });
    });
    next();
  });

  // Installs /.well-known/oauth-authorization-server, /register, /authorize,
  // /token, /revoke — this server acts as both the authorization server and
  // the resource server, so mcpAuthRouter (not mcpAuthMetadataRouter, which
  // is for resource-only servers delegating to an external AS) is correct.
  // Its own OAuth endpoints already carry their own express-rate-limit
  // config (register: 20/hr, token: 50/15min) — only /mcp itself needed one
  // added explicitly, below.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl,
      resourceServerUrl,
      resourceName: "factorio-mcp-server",
    }),
  );

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // llms.txt convention (llmstxt.org) — a plaintext entry point curating
  // the most relevant content for an LLM/agent, analogous to robots.txt.
  // Served as plain text, not HTML, per the convention (#33).
  app.get("/llms.txt", (_req, res) => {
    res.type("text/plain").send(LLMS_TXT);
  });

  // Anyone who finds the hosted URL and visits it in a browser (rather than
  // already knowing to add it as an MCP connector) previously got Express's
  // raw "Cannot GET /" — this explains what the service is instead (#34).
  app.get("/", (_req, res) => {
    res.type("html").send(HOMEPAGE_HTML);
  });

  // Shared styling for the homepage and /docs — one file so the two pages
  // can't visually drift apart the way their content used to (#63).
  app.get("/site.css", (_req, res) => {
    res.type("text/css").send(SITE_CSS);
  });

  // Full README, rendered to HTML at build time rather than hand-duplicated
  // — see src/scripts/build-docs.ts (#63).
  app.get("/docs", (_req, res) => {
    res.type("html").send(DOCS_HTML);
  });

  const requireAuth = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceServerUrl),
  });

  // Generous relative to the OAuth endpoints above (this is the actual
  // tool-calling route, hit repeatedly within a normal session) but still
  // bounds a runaway or malicious client now that reachability isn't
  // tailnet-gated — the SDK's own auth endpoints don't cover this route.
  const mcpRateLimit = rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false });

  // cors() must run before requireAuth: a CORS preflight (OPTIONS) never
  // carries credentials, so it can't pass the bearer-auth check — cors()
  // answers it directly (matching how mcpAuthRouter's own routes already
  // behave) and only lets real GET/POST/DELETE requests continue past it.
  app.all(path, cors(), mcpRateLimit, express.json(), requireAuth, async (req: Request, res: Response) => {
    try {
      await handleMcpRequest(req, res);
    } catch (error) {
      console.error("Error handling MCP HTTP request:", error);
      if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
    }
  });

  // Explicit 0.0.0.0: Node's no-host default is ambiguous enough across
  // environments that Fly's own deploy smoke-check flagged this app as
  // "not listening on the expected address" despite actually being
  // reachable — binding explicitly removes the ambiguity outright.
  return app.listen(options.port, "0.0.0.0", () => {
    console.error(`factorio-mcp-server listening on ${options.publicUrl}${path} (OAuth required; issuer ${issuerUrl.toString()})`);
  });
}
