import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { ConductorClient } from "@conductor-apps/conductor-client";
import type { AppConfig } from "../../src/config.ts";
import {
  InstallationsRepository,
  OauthStatesRepository,
  openDatabase,
  ProcessedEventsRepository,
  RunsRepository,
  TurnsRepository,
  WebhookDeliveriesRepository,
} from "../../src/db/index.ts";
import { handleOauthCallback } from "../../src/http/oauth.ts";
import { exchangeAuthorizationCode } from "../../src/linear/oauth.ts";
import { LinearTokenProvider } from "../../src/linear/tokens.ts";
import { OutboxRepository, OutboxWorker } from "../../src/outbox/index.ts";
import { createOutboxDispatcher } from "../../src/runs/index.ts";
import type { AppContext } from "../../src/runs/types.ts";

const TOKEN_KEY = "t".repeat(32);
const databases: Database[] = [];
const servers: Array<{ stop: (close?: boolean) => void }> = [];

afterEach(() => {
  while (servers.length > 0) {
    servers.pop()?.stop(true);
  }
  while (databases.length > 0) {
    databases.pop()?.close();
  }
});

function stubConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    linearOauthClientId: "cid",
    linearOauthClientSecret: "csecret",
    linearWebhookSigningSecret: "whsec",
    linearOrganizationId: "org-override-1",
    linearOwnerUserId: "owner",
    conductorApiKey: "ckey",
    conductorProjectId: "proj",
    routingMarkerSigningSecret: "r".repeat(32),
    tokenEncryptionKey: TOKEN_KEY,
    publicBaseUrl: "https://agent.example.com",
    port: 3131,
    dbPath: ":memory:",
    conductorInitialInstruction: "Work.",
    conductorStatusPollMs: 10,
    conductorStatusTimeoutMs: 1_000,
    conductorSessionPollMs: 10,
    conductorSessionTimeoutMs: 1_000,
    conductorBranch: undefined,
    outboxPollMs: 10,
    conductorApiBaseUrl: undefined,
    conductorAllowInsecureHttpForTests: false,
    linearGraphqlUrl: undefined,
    linearOauthTokenUrl: undefined,
    ...overrides,
  };
}

function buildCtx(db: Database, config: AppConfig): AppContext {
  const installations = new InstallationsRepository(db, TOKEN_KEY);
  const outbox = new OutboxRepository(db);
  const tokens = new LinearTokenProvider({
    installations,
    clientId: config.linearOauthClientId,
    clientSecret: config.linearOauthClientSecret,
    ...(config.linearGraphqlUrl !== undefined
      ? { graphqlUrl: config.linearGraphqlUrl }
      : {}),
    ...(config.linearOauthTokenUrl !== undefined
      ? { tokenUrl: config.linearOauthTokenUrl }
      : {}),
  });
  const outboxWorker = new OutboxWorker({
    outbox,
    dispatch: createOutboxDispatcher({ tokens }),
  });
  return {
    config,
    db,
    repos: {
      installations,
      runs: new RunsRepository(db),
      turns: new TurnsRepository(db),
      outbox,
      processedEvents: new ProcessedEventsRepository(db),
      webhookDeliveries: new WebhookDeliveriesRepository(db),
      oauthStates: new OauthStatesRepository(db),
    },
    conductor: new ConductorClient({ apiKey: "unused" }),
    conductorOwnerUserId: "conductor-owner",
    tokens,
    outboxWorker,
    version: "0.1.0",
    now: () => Date.now(),
    shuttingDown: false,
    databaseClosed: false,
  };
}

describe("OAuth endpoint overrides", () => {
  test("exchangeAuthorizationCode posts to the configured tokenUrl", async () => {
    let hitTokenUrl = false;
    const server = Bun.serve({
      port: 0,
      async fetch(request): Promise<Response> {
        const url = new URL(request.url);
        if (request.method === "POST" && url.pathname === "/oauth/token") {
          hitTokenUrl = true;
          return Response.json({
            access_token: "access-from-double",
            refresh_token: "refresh-from-double",
            token_type: "Bearer",
            scope: "read,write",
            expires_in: 3600,
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);
    const port = server.port;
    if (port === undefined) {
      throw new Error("test server missing port");
    }

    const bundle = await exchangeAuthorizationCode({
      code: "auth-code",
      clientId: "cid",
      clientSecret: "csecret",
      redirectUri: "https://agent.example.com/oauth/callback",
      tokenUrl: `http://127.0.0.1:${port}/oauth/token`,
    });

    expect(hitTokenUrl).toBe(true);
    expect(bundle.accessToken).toBe("access-from-double");
    expect(bundle.refreshToken).toBe("refresh-from-double");
  });

  test("oauth callback uses LINEAR_OAUTH_TOKEN_URL and LINEAR_GRAPHQL_URL", async () => {
    const orgId = "org-override-1";
    let tokenHits = 0;
    let graphqlHits = 0;

    const linear = Bun.serve({
      port: 0,
      async fetch(request): Promise<Response> {
        const url = new URL(request.url);
        if (request.method === "POST" && url.pathname === "/oauth/token") {
          tokenHits += 1;
          return Response.json({
            access_token: "install-access",
            refresh_token: "install-refresh",
            token_type: "Bearer",
            scope: "read,write,app:assignable,app:mentionable",
            expires_in: 3600,
          });
        }
        if (request.method === "POST" && url.pathname === "/graphql") {
          graphqlHits += 1;
          return Response.json({
            data: {
              viewer: {
                id: "app-user-1",
                name: "Test Agent",
                organization: { id: orgId, name: "Override Org" },
              },
            },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(linear);
    const port = linear.port;
    if (port === undefined) {
      throw new Error("test server missing port");
    }
    const base = `http://127.0.0.1:${port}`;

    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const now = Date.now();
    const config = stubConfig({
      linearOrganizationId: orgId,
      linearGraphqlUrl: `${base}/graphql`,
      linearOauthTokenUrl: `${base}/oauth/token`,
    });
    const ctx = buildCtx(db, config);
    ctx.now = () => now;
    const state = "oauth-state-hex";
    ctx.repos.oauthStates.save(state, now, 10 * 60 * 1_000);

    const response = await handleOauthCallback(
      ctx,
      new URL(`https://agent.example.com/oauth/callback?code=test-code&state=${state}`),
    );

    expect(response.status).toBe(200);
    expect(tokenHits).toBe(1);
    expect(graphqlHits).toBe(1);

    const installation = await ctx.repos.installations.get(orgId);
    expect(installation?.accessToken).toBe("install-access");
    expect(installation?.refreshToken).toBe("install-refresh");
    expect(installation?.organizationName).toBe("Override Org");
  });
});
