import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startHttpServer } from "./http-server.js";

const REDIRECT_URI = "http://localhost:9999/callback";
const MCP_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

let server: Server;
let base: string;

before(async () => {
  server = startHttpServer({ port: 0, publicUrl: "http://localhost", oauthDbPath: ":memory:" });
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

/** Register -> authorize -> token over HTTP, exactly as a connector does. */
async function obtainAccessToken(): Promise<string> {
  const reg = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none" }),
  });
  assert.equal(reg.status, 201);
  const { client_id } = (await reg.json()) as { client_id: string };

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorizeUrl = new URL(`${base}/authorize`);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  const auth = await fetch(authorizeUrl, { redirect: "manual" });
  assert.equal(auth.status, 302);
  const code = new URL(auth.headers.get("location")!).searchParams.get("code")!;

  const tok = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id, redirect_uri: REDIRECT_URI }),
  });
  assert.equal(tok.status, 200);
  return ((await tok.json()) as { access_token: string }).access_token;
}

/** The transport may answer as plain JSON or as a one-event SSE stream. */
async function readJsonRpc(res: globalThis.Response): Promise<{ result?: Record<string, unknown>; error?: unknown }> {
  const text = await res.text();
  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    const data = text.split("\n").find((line) => line.startsWith("data:"));
    return JSON.parse(data!.slice("data:".length));
  }
  return JSON.parse(text);
}

test("an unknown bearer token gets 401 + WWW-Authenticate, not 500 (#12)", async () => {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, authorization: "Bearer not-a-real-token" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(res.status, 401);
  const wwwAuth = res.headers.get("www-authenticate") ?? "";
  assert.match(wwwAuth, /error="invalid_token"/);
  assert.match(wwwAuth, /resource_metadata=/);
});

test("refreshing with an unknown refresh token gets 400 invalid_grant, not 500 (#12)", async () => {
  const reg = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none" }),
  });
  const { client_id } = (await reg.json()) as { client_id: string };
  const res = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "not-a-real-refresh-token", client_id }),
  });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "invalid_grant");
});

test("authenticated initialize and tools/list succeed end to end", async () => {
  const token = await obtainAccessToken();
  const headers = { ...MCP_HEADERS, authorization: `Bearer ${token}` };

  const init = await fetch(`${base}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    }),
  });
  assert.equal(init.status, 200);
  assert.ok((await readJsonRpc(init)).result?.serverInfo);

  const list = await fetch(`${base}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  });
  assert.equal(list.status, 200);
  const tools = (await readJsonRpc(list)).result?.tools as { name: string }[];
  assert.ok(tools.some((t) => t.name === "ping"));
});
