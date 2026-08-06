import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Response } from "express";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { PublicAutoApproveOAuthProvider } from "./oauth-provider.js";

async function withTempDbPath(fn: (dbPath: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "factorio-mcp-oauth-test-"));
  try {
    await fn(join(dir, "oauth.db"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function fakeResponse(): { res: Response; capturedUrl: () => string | undefined } {
  let url: string | undefined;
  const res = {
    redirect: (_status: number, redirectUrl: string) => {
      url = redirectUrl;
    },
  } as unknown as Response;
  return { res, capturedUrl: () => url };
}

async function registerTestClient(provider: PublicAutoApproveOAuthProvider): Promise<OAuthClientInformationFull> {
  return provider.clientsStore.registerClient!({ redirect_uris: ["http://localhost:9999/callback"] });
}

test("full flow: register -> authorize -> exchange code -> verify -> refresh -> revoke", async () => {
  await withTempDbPath(async (dbPath) => {
    const provider = new PublicAutoApproveOAuthProvider(dbPath);
    const client = await registerTestClient(provider);

    const { res, capturedUrl } = fakeResponse();
    await provider.authorize(client, { codeChallenge: "challenge123", redirectUri: "http://localhost:9999/callback", scopes: ["tools"] }, res);
    const redirectUrl = new URL(capturedUrl()!);
    const code = redirectUrl.searchParams.get("code")!;
    assert.ok(code);

    const challenge = await provider.challengeForAuthorizationCode(client, code);
    assert.equal(challenge, "challenge123");

    const tokens = await provider.exchangeAuthorizationCode(client, code);
    assert.equal(tokens.token_type, "bearer");
    assert.ok(tokens.access_token);
    assert.ok(tokens.refresh_token);

    // A used authorization code can't be exchanged again.
    await assert.rejects(() => provider.exchangeAuthorizationCode(client, code), /Unknown or expired/);

    const authInfo = await provider.verifyAccessToken(tokens.access_token);
    assert.equal(authInfo.clientId, client.client_id);
    assert.deepEqual(authInfo.scopes, ["tools"]);

    const refreshed = await provider.exchangeRefreshToken(client, tokens.refresh_token!);
    assert.ok(refreshed.access_token);
    assert.notEqual(refreshed.access_token, tokens.access_token);

    await provider.revokeToken(client, { token: refreshed.access_token, token_type_hint: "access_token" });
    await assert.rejects(() => provider.verifyAccessToken(refreshed.access_token), /Invalid access token/);
  });
});

test("registered clients and issued tokens survive a fresh provider instance pointed at the same db file", async () => {
  await withTempDbPath(async (dbPath) => {
    const first = new PublicAutoApproveOAuthProvider(dbPath);
    const client = await registerTestClient(first);

    const { res, capturedUrl } = fakeResponse();
    await first.authorize(client, { codeChallenge: "c", redirectUri: "http://localhost:9999/callback", scopes: [] }, res);
    const code = new URL(capturedUrl()!).searchParams.get("code")!;
    const tokens = await first.exchangeAuthorizationCode(client, code);

    // Simulates a process restart/redeploy: a brand-new instance, same file.
    const second = new PublicAutoApproveOAuthProvider(dbPath);

    const rehydratedClient = second.clientsStore.getClient(client.client_id);
    assert.deepEqual(rehydratedClient, client);

    const authInfo = await second.verifyAccessToken(tokens.access_token);
    assert.equal(authInfo.clientId, client.client_id);
  });
});

test("in-flight authorization codes are deliberately NOT persisted across instances", async () => {
  await withTempDbPath(async (dbPath) => {
    const first = new PublicAutoApproveOAuthProvider(dbPath);
    const client = await registerTestClient(first);

    const { res, capturedUrl } = fakeResponse();
    await first.authorize(client, { codeChallenge: "c", redirectUri: "http://localhost:9999/callback", scopes: [] }, res);
    const code = new URL(capturedUrl()!).searchParams.get("code")!;

    const second = new PublicAutoApproveOAuthProvider(dbPath);
    await assert.rejects(() => second.exchangeAuthorizationCode(client, code), /Unknown or expired/);
  });
});

test("verifyAccessToken throws a clear error for an unknown token", async () => {
  await withTempDbPath(async (dbPath) => {
    const provider = new PublicAutoApproveOAuthProvider(dbPath);
    await assert.rejects(() => provider.verifyAccessToken("not-a-real-token"), /Invalid access token/);
  });
});

test("exchangeRefreshToken throws when the refresh token belongs to a different client", async () => {
  await withTempDbPath(async (dbPath) => {
    const provider = new PublicAutoApproveOAuthProvider(dbPath);
    const clientA = await registerTestClient(provider);
    const clientB = await registerTestClient(provider);

    const { res, capturedUrl } = fakeResponse();
    await provider.authorize(clientA, { codeChallenge: "c", redirectUri: "http://localhost:9999/callback", scopes: [] }, res);
    const code = new URL(capturedUrl()!).searchParams.get("code")!;
    const tokens = await provider.exchangeAuthorizationCode(clientA, code);

    await assert.rejects(() => provider.exchangeRefreshToken(clientB, tokens.refresh_token!), /Invalid refresh token/);
  });
});
