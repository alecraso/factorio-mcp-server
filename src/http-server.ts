import express, { type Request, type Response } from "express";
import cors from "cors";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { createMcpServer } from "./server.js";
import { SingleUserOAuthProvider } from "./oauth-provider.js";

export interface StartHttpServerOptions {
  port: number;
  /** MCP endpoint path. Default "/mcp". */
  path?: string;
  /** The externally-reachable HTTPS origin this server is actually served under (e.g. a Tailscale Funnel URL) — required so OAuth metadata/redirects advertise a URL clients can really reach, not localhost. */
  publicUrl: string;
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

export function startHttpServer(options: StartHttpServerOptions): void {
  const path = options.path ?? "/mcp";
  const issuerUrl = new URL(options.publicUrl);
  const resourceServerUrl = new URL(path, options.publicUrl);

  const provider = new SingleUserOAuthProvider();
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
    console.error(`--> ${req.method} ${req.originalUrl} from ${req.ip} origin=${req.headers.origin ?? "-"} auth=${req.headers.authorization ? "present" : "-"}`);
    res.on("finish", () => {
      console.error(`<-- ${req.method} ${req.originalUrl} ${res.statusCode} (${Date.now() - start}ms)`);
    });
    next();
  });

  // Installs /.well-known/oauth-authorization-server, /register, /authorize,
  // /token, /revoke — this server acts as both the authorization server and
  // the resource server, so mcpAuthRouter (not mcpAuthMetadataRouter, which
  // is for resource-only servers delegating to an external AS) is correct.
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

  const requireAuth = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceServerUrl),
  });

  // cors() must run before requireAuth: a CORS preflight (OPTIONS) never
  // carries credentials, so it can't pass the bearer-auth check — cors()
  // answers it directly (matching how mcpAuthRouter's own routes already
  // behave) and only lets real GET/POST/DELETE requests continue past it.
  app.all(path, cors(), express.json(), requireAuth, async (req: Request, res: Response) => {
    try {
      await handleMcpRequest(req, res);
    } catch (error) {
      console.error("Error handling MCP HTTP request:", error);
      if (!res.headersSent) res.status(500).json({ error: "Internal server error" });
    }
  });

  app.listen(options.port, () => {
    console.error(`factorio-mcp-server listening on ${options.publicUrl}${path} (OAuth required; issuer ${issuerUrl.toString()})`);
  });
}
