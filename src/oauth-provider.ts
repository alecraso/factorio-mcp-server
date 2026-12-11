import { randomUUID, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Response } from "express";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

const ACCESS_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days — long-lived since re-auth means re-clicking through the flow, not a login this server can prompt for.

interface StoredAuthorizationCode {
  clientId: string;
  codeChallenge: string;
  scopes: string[];
  resource?: URL;
}

interface StoredToken {
  clientId: string;
  scopes: string[];
  expiresAt: number;
  resource?: URL;
}

interface TokenRow {
  client_id: string;
  scopes: string;
  expires_at: number;
  resource: string | null;
}

/**
 * A public, auto-approve OAuth 2.1 provider — every authorization request is
 * granted immediately, with no consent screen and no per-user identity.
 *
 * This is deliberately not "real" auth: OAuth exists here purely because
 * Claude's remote-connector UI only knows how to authenticate via OAuth
 * (there's no field for a static bearer token). Auto-approving everyone
 * remains correct even now that this is a public deployment (#17) because
 * every tool call is stateless computation over public Factorio game data —
 * there is no per-user secret, PII, or mutable state this server holds that
 * an authorization step would actually be protecting. Revisit this if that
 * ever stops being true (e.g. #22's RCON live-game-control research lands
 * and starts mutating a real, shared game state).
 *
 * Registered clients and issued tokens are persisted to SQLite (`dbPath`)
 * so a restart/redeploy doesn't force every connected user to re-auth —
 * see #18. In-flight authorization codes are deliberately kept in-memory
 * only: they live for seconds during a single redirect round-trip, so
 * losing one to a restart just means retrying the login, not a real gap.
 */
export class PublicAutoApproveOAuthProvider implements OAuthServerProvider {
  private readonly db: DatabaseSync;
  private readonly codes = new Map<string, StoredAuthorizationCode>();

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_access_tokens (
        token TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        scopes TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        resource TEXT
      );
      CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
        token TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        scopes TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        resource TEXT
      );
    `);
  }

  readonly clientsStore: OAuthRegisteredClientsStore = {
    getClient: (clientId) => {
      const row = this.db
        .prepare("SELECT data FROM oauth_clients WHERE client_id = ?")
        .get(clientId) as { data: string } | undefined;
      return row ? (JSON.parse(row.data) as OAuthClientInformationFull) : undefined;
    },
    registerClient: (client) => {
      const full: OAuthClientInformationFull = {
        ...client,
        client_id: randomUUID(),
        client_id_issued_at: Math.floor(Date.now() / 1000),
      };
      this.db
        .prepare("INSERT INTO oauth_clients (client_id, data) VALUES (?, ?)")
        .run(full.client_id, JSON.stringify(full));
      console.error("Registered OAuth client:", JSON.stringify(full, null, 2));
      return full;
    },
  };

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const code = randomBytes(32).toString("hex");
    this.codes.set(code, {
      clientId: client.client_id,
      codeChallenge: params.codeChallenge,
      scopes: params.scopes ?? [],
      resource: params.resource,
    });
    const redirect = new URL(params.redirectUri);
    redirect.searchParams.set("code", code);
    if (params.state) redirect.searchParams.set("state", params.state);
    res.redirect(302, redirect.toString());
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const stored = this.codes.get(authorizationCode);
    if (!stored || stored.clientId !== client.client_id) {
      throw new InvalidGrantError("Unknown or expired authorization code");
    }
    return stored.codeChallenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<OAuthTokens> {
    const stored = this.codes.get(authorizationCode);
    if (!stored || stored.clientId !== client.client_id) {
      throw new InvalidGrantError("Unknown or expired authorization code");
    }
    this.codes.delete(authorizationCode);
    return this.issueTokens(client.client_id, stored.scopes, stored.resource);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const stored = this.readToken("oauth_refresh_tokens", refreshToken);
    if (!stored || stored.clientId !== client.client_id) {
      throw new InvalidGrantError("Invalid refresh token");
    }
    return this.issueTokens(client.client_id, scopes ?? stored.scopes, resource ?? stored.resource);
  }

  // Must throw the SDK's OAuth error types, not plain Errors: requireBearerAuth
  // and the /token handler turn anything else into a 500, which a client reads
  // as "server broken" rather than "re-authenticate" — an unknown token then
  // fails forever instead of prompting a refresh or reconnect (#12).
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const stored = this.readToken("oauth_access_tokens", token);
    if (!stored) throw new InvalidTokenError("Invalid access token");
    if (stored.expiresAt < Date.now() / 1000) {
      this.db.prepare("DELETE FROM oauth_access_tokens WHERE token = ?").run(token);
      throw new InvalidTokenError("Access token expired");
    }
    return { token, clientId: stored.clientId, scopes: stored.scopes, expiresAt: stored.expiresAt, resource: stored.resource };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    this.db.prepare("DELETE FROM oauth_access_tokens WHERE token = ?").run(request.token);
    this.db.prepare("DELETE FROM oauth_refresh_tokens WHERE token = ?").run(request.token);
  }

  private readToken(table: "oauth_access_tokens" | "oauth_refresh_tokens", token: string): StoredToken | undefined {
    const row = this.db.prepare(`SELECT client_id, scopes, expires_at, resource FROM ${table} WHERE token = ?`).get(token) as
      | TokenRow
      | undefined;
    if (!row) return undefined;
    return {
      clientId: row.client_id,
      scopes: JSON.parse(row.scopes) as string[],
      expiresAt: row.expires_at,
      resource: row.resource ? new URL(row.resource) : undefined,
    };
  }

  private issueTokens(clientId: string, scopes: string[], resource?: URL): OAuthTokens {
    const accessToken = randomBytes(32).toString("hex");
    const refreshToken = randomBytes(32).toString("hex");
    const expiresAt = Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_SECONDS;
    const scopesJson = JSON.stringify(scopes);
    const resourceStr = resource?.toString() ?? null;

    this.db
      .prepare("INSERT INTO oauth_access_tokens (token, client_id, scopes, expires_at, resource) VALUES (?, ?, ?, ?, ?)")
      .run(accessToken, clientId, scopesJson, expiresAt, resourceStr);
    this.db
      .prepare("INSERT INTO oauth_refresh_tokens (token, client_id, scopes, expires_at, resource) VALUES (?, ?, ?, ?, ?)")
      .run(refreshToken, clientId, scopesJson, expiresAt, resourceStr);

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      scope: scopes.join(" ") || undefined,
    };
  }
}
