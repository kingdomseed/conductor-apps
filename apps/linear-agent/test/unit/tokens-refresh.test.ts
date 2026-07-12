import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { InstallationsRepository, openDatabase } from "../../src/db/index.ts";
import { LinearTokenProvider } from "../../src/linear/tokens.ts";

const TOKEN_KEY = "t".repeat(32);
const ORG_ID = "org-401-retry";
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

describe("LinearTokenProvider 401 auth retry", () => {
  test("force-refreshes once on 401 and retries successfully", async () => {
    let graphqlHits = 0;
    let refreshHits = 0;
    let requiredAccessToken = "stale-access-token";

    const server = Bun.serve({
      port: 0,
      async fetch(request): Promise<Response> {
        const url = new URL(request.url);

        if (request.method === "POST" && url.pathname === "/oauth/token") {
          refreshHits += 1;
          const form = await request.formData();
          expect(String(form.get("grant_type"))).toBe("refresh_token");
          expect(String(form.get("refresh_token"))).toBe("valid-refresh-token");
          requiredAccessToken = "fresh-access-token";
          return Response.json({
            access_token: "fresh-access-token",
            refresh_token: "fresh-refresh-token",
            token_type: "Bearer",
            scope: "read,write,app:assignable,app:mentionable",
            expires_in: 3600,
          });
        }

        if (request.method === "POST" && url.pathname === "/graphql") {
          graphqlHits += 1;
          const auth = request.headers.get("authorization");
          if (auth !== `Bearer ${requiredAccessToken}`) {
            return new Response("unauthorized", { status: 401 });
          }
          return Response.json({
            data: {
              viewer: {
                id: "app-user",
                name: "Agent",
                organization: { id: ORG_ID, name: "Org" },
              },
            },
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
    const base = `http://127.0.0.1:${port}`;

    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const installations = new InstallationsRepository(db, TOKEN_KEY);
    const now = Date.now();
    // Far-future expiry so ensureFresh does not refresh on its own.
    await installations.save(
      {
        organizationId: ORG_ID,
        organizationName: "Org",
        appUserId: "app-user",
        appUserName: "Agent",
      },
      {
        accessToken: "stale-access-token",
        refreshToken: "valid-refresh-token",
        tokenType: "Bearer",
        scopes: "read,write,app:assignable,app:mentionable",
        expiresAt: now + 60 * 60 * 1_000,
      },
      now,
    );

    // Invalidate server-side while local expiry is still fresh.
    requiredAccessToken = "server-invalidated-token";

    const provider = new LinearTokenProvider({
      installations,
      clientId: "cid",
      clientSecret: "csecret",
      now: () => now,
      graphqlUrl: `${base}/graphql`,
      tokenUrl: `${base}/oauth/token`,
    });

    const client = await provider.getClient(ORG_ID);
    const identity = await client.fetchViewerIdentity();

    expect(identity.organizationId).toBe(ORG_ID);
    expect(graphqlHits).toBe(2);
    expect(refreshHits).toBe(1);

    const persisted = await installations.get(ORG_ID);
    expect(persisted?.accessToken).toBe("fresh-access-token");
    expect(persisted?.refreshToken).toBe("fresh-refresh-token");
  });

  test("does not refresh on non-401 errors", async () => {
    let refreshHits = 0;
    const server = Bun.serve({
      port: 0,
      async fetch(request): Promise<Response> {
        const url = new URL(request.url);
        if (request.method === "POST" && url.pathname === "/oauth/token") {
          refreshHits += 1;
          return Response.json({
            access_token: "should-not-be-used",
            refresh_token: "should-not-be-used",
            token_type: "Bearer",
            scope: "read",
            expires_in: 3600,
          });
        }
        if (request.method === "POST" && url.pathname === "/graphql") {
          return new Response("boom", { status: 500 });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);
    const port = server.port;
    if (port === undefined) {
      throw new Error("test server missing port");
    }
    const base = `http://127.0.0.1:${port}`;

    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const installations = new InstallationsRepository(db, TOKEN_KEY);
    const now = Date.now();
    await installations.save(
      {
        organizationId: ORG_ID,
        organizationName: "Org",
        appUserId: "app-user",
        appUserName: "Agent",
      },
      {
        accessToken: "access",
        refreshToken: "refresh",
        tokenType: "Bearer",
        scopes: "read",
        expiresAt: now + 60 * 60 * 1_000,
      },
      now,
    );

    const provider = new LinearTokenProvider({
      installations,
      clientId: "cid",
      clientSecret: "csecret",
      now: () => now,
      graphqlUrl: `${base}/graphql`,
      tokenUrl: `${base}/oauth/token`,
    });

    const client = await provider.getClient(ORG_ID);
    await expect(client.fetchViewerIdentity()).rejects.toThrow(/HTTP 500/);
    expect(refreshHits).toBe(0);
  });
});
