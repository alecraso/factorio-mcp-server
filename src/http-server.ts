import { createServer as createNodeHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "./server.js";

export interface StartHttpServerOptions {
  port: number;
  /** MCP endpoint path. Default "/mcp". */
  path?: string;
  /** If set, requests must carry `Authorization: Bearer <authToken>` or get a 401. Unset means open to anyone reachable on the port — fine on a Tailscale-only interface, not on the open internet. */
  authToken?: string;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw.length > 0 ? JSON.parse(raw) : undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function isAuthorized(req: IncomingMessage, authToken: string | undefined): boolean {
  if (!authToken) return true;
  return req.headers.authorization === `Bearer ${authToken}`;
}

/**
 * A fresh McpServer + StreamableHTTPServerTransport per request, in
 * stateless mode (no sessionIdGenerator). Simpler than tracking sessions
 * across requests, and appropriate here: every tool re-derives everything it
 * needs from the shared data-layer singletons (which have their own caching)
 * rather than from anything held on the McpServer/transport instance itself.
 */
async function handleMcpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const mcpServer = createMcpServer();
  res.on("close", () => {
    void transport.close();
    void mcpServer.close();
  });

  const parsedBody = req.method === "POST" ? await readJsonBody(req) : undefined;
  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, parsedBody);
}

export function startHttpServer(options: StartHttpServerOptions): void {
  const path = options.path ?? "/mcp";

  const httpServer = createNodeHttpServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");

      if (url.pathname === "/health") {
        sendJson(res, 200, { status: "ok" });
        return;
      }
      if (url.pathname !== path) {
        sendJson(res, 404, { error: "Not found" });
        return;
      }
      if (!isAuthorized(req, options.authToken)) {
        sendJson(res, 401, { error: "Unauthorized" });
        return;
      }

      try {
        await handleMcpRequest(req, res);
      } catch (error) {
        console.error("Error handling MCP HTTP request:", error);
        if (!res.headersSent) sendJson(res, 500, { error: "Internal server error" });
      }
    })();
  });

  httpServer.listen(options.port, () => {
    console.error(
      `factorio-mcp-server listening on http://localhost:${options.port}${path}` +
        (options.authToken ? " (bearer token required)" : " (no auth — restrict network access accordingly)"),
    );
  });
}
