import { randomUUID, randomBytes } from "node:crypto";
import type { Response } from "express";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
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

/**
 * A single-user, auto-approve OAuth 2.1 provider.
 *
 * This server has exactly one intended user — whoever controls the network
 * path it's exposed on (a Tailscale Funnel URL only this account can
 * create). There's no separate identity to authenticate and no consent
 * screen to build, so every authorization request is granted immediately.
 * OAuth exists here purely because Claude's remote-connector UI only knows
 * how to authenticate via OAuth (there's no field for a static bearer
 * token) — this satisfies that protocol requirement without pretending to
 * be a multi-tenant service.
 *
 * Everything is in-memory and resets on server restart: registered clients,
 * issued codes, and tokens all disappear, meaning a restart requires
 * re-adding the connector. Acceptable for a personal tool; not something to
 * carry over as-is if this ever serves more than one person.
 */
export class SingleUserOAuthProvider implements OAuthServerProvider {
  private readonly clients = new Map<string, OAuthClientInformationFull>();
  private readonly codes = new Map<string, StoredAuthorizationCode>();
  private readonly tokens = new Map<string, StoredToken>();
  private readonly refreshTokens = new Map<string, StoredToken>();

  readonly clientsStore: OAuthRegisteredClientsStore = {
    getClient: (clientId) => this.clients.get(clientId),
    registerClient: (client) => {
      const full: OAuthClientInformationFull = {
        ...client,
        client_id: randomUUID(),
        client_id_issued_at: Math.floor(Date.now() / 1000),
      };
      this.clients.set(full.client_id, full);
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
      throw new Error("Unknown or expired authorization code");
    }
    return stored.codeChallenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<OAuthTokens> {
    const stored = this.codes.get(authorizationCode);
    if (!stored || stored.clientId !== client.client_id) {
      throw new Error("Unknown or expired authorization code");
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
    const stored = this.refreshTokens.get(refreshToken);
    if (!stored || stored.clientId !== client.client_id) {
      throw new Error("Invalid refresh token");
    }
    return this.issueTokens(client.client_id, scopes ?? stored.scopes, resource ?? stored.resource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const stored = this.tokens.get(token);
    if (!stored) throw new Error("Invalid access token");
    if (stored.expiresAt < Date.now() / 1000) {
      this.tokens.delete(token);
      throw new Error("Access token expired");
    }
    return { token, clientId: stored.clientId, scopes: stored.scopes, expiresAt: stored.expiresAt, resource: stored.resource };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    this.tokens.delete(request.token);
    this.refreshTokens.delete(request.token);
  }

  private issueTokens(clientId: string, scopes: string[], resource?: URL): OAuthTokens {
    const accessToken = randomBytes(32).toString("hex");
    const refreshToken = randomBytes(32).toString("hex");
    const expiresAt = Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_SECONDS;
    const record: StoredToken = { clientId, scopes, expiresAt, resource };
    this.tokens.set(accessToken, record);
    this.refreshTokens.set(refreshToken, record);
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      scope: scopes.join(" ") || undefined,
    };
  }
}
