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
import type { Run } from "../../src/domain/types.ts";
import { LinearTokenProvider } from "../../src/linear/tokens.ts";
import { OutboxRepository, OutboxWorker } from "../../src/outbox/index.ts";
import { createOutboxDispatcher } from "../../src/runs/index.ts";
import {
  applyLinearWorkspaceName,
  waitForProvisionedTarget,
  waitForWorkspaceReady,
} from "../../src/runs/provision-target.ts";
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
    linearOrganizationId: "org-1",
    linearOwnerUserId: "owner",
    conductorApiKey: "test-api-key",
    conductorProjectId: "proj",
    routingMarkerSigningSecret: "r".repeat(32),
    tokenEncryptionKey: TOKEN_KEY,
    publicBaseUrl: "https://agent.example.com",
    port: 3131,
    dbPath: ":memory:",
    conductorInitialInstruction: "Work.",
    conductorStatusPollMs: 5,
    conductorStatusTimeoutMs: 2_000,
    conductorSessionPollMs: 5,
    conductorSessionTimeoutMs: 2_000,
    conductorBranch: undefined,
    outboxPollMs: 10,
    conductorApiBaseUrl: undefined,
    conductorAllowInsecureHttpForTests: false,
    linearGraphqlUrl: undefined,
    linearOauthTokenUrl: undefined,
    ...overrides,
  };
}

function stubRun(overrides: Partial<Run> = {}): Run {
  return {
    organizationId: "org-1",
    agentSessionId: "session-1",
    phase: "claimed",
    ownerLinearUserId: "owner",
    ownerConductorUserId: "conductor-owner",
    workspaceId: "ws-1",
    conductorSessionId: "cs-1",
    conductorDeepLink: "https://conductor.build/x",
    issueIdentifier: "TOM-1",
    promptContext: "ctx",
    createCalls: 1,
    failureMessage: null,
    cancellationRequestedAt: null,
    cancellationSentAt: null,
    cancellationCompletedAt: null,
    cancellationAttempts: 0,
    cancellationNextAttemptAt: null,
    cancellationLastError: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function buildCtx(db: Database, config: AppConfig, conductorBaseUrl: string): AppContext {
  const installations = new InstallationsRepository(db, TOKEN_KEY);
  const outbox = new OutboxRepository(db);
  const tokens = new LinearTokenProvider({
    installations,
    clientId: config.linearOauthClientId,
    clientSecret: config.linearOauthClientSecret,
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
    conductor: new ConductorClient({
      apiKey: config.conductorApiKey,
      baseUrl: conductorBaseUrl,
      allowInsecureHttpForTests: true,
    }),
    conductorOwnerUserId: "conductor-owner",
    tokens,
    outboxWorker,
    version: "0.1.0",
    now: () => Date.now(),
    shuttingDown: false,
    databaseClosed: false,
  };
}

describe("applyLinearWorkspaceName", () => {
  test("leaves a hosted workspace with no name unchanged", async () => {
    let renameCalls = 0;
    const server = Bun.serve({
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/v0/workspaces/ws-1") {
          return Response.json({
            id: "ws-1",
            name: null,
            createdAt: new Date().toISOString(),
            deepLink: "https://conductor.build/ws-1",
          });
        }
        if (request.method === "POST" && url.pathname === "/v0/workspaces/ws-1/rename") {
          renameCalls += 1;
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);
    const port = server.port;
    if (port === undefined) {
      throw new Error("test server missing port");
    }

    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const ctx = buildCtx(db, stubConfig(), `http://127.0.0.1:${port}`);

    await applyLinearWorkspaceName(ctx, "ws-1");

    expect(renameCalls).toBe(0);
  });
});

describe("waitForWorkspaceReady", () => {
  test("retries transient status-read failures until ready", async () => {
    let statusReads = 0;
    const server = Bun.serve({
      port: 0,
      async fetch(request): Promise<Response> {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/v0/workspaces/ws-1/status") {
          statusReads += 1;
          if (statusReads === 1) {
            return new Response("bad gateway", { status: 502 });
          }
          return Response.json({
            workspaceId: "ws-1",
            status: "ready",
            lifecycleStep: null,
            updatedAt: new Date().toISOString(),
            errorMessage: null,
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

    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const ctx = buildCtx(db, stubConfig(), `http://127.0.0.1:${port}`);

    const result = await waitForWorkspaceReady(ctx, stubRun(), "ws-1");
    expect(result).toBe("ready");
    expect(statusReads).toBeGreaterThanOrEqual(2);
  });

  test("still fails immediately on terminal workspace status", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(request): Promise<Response> {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/v0/workspaces/ws-1/status") {
          return Response.json({
            workspaceId: "ws-1",
            status: "archived",
            lifecycleStep: null,
            updatedAt: new Date().toISOString(),
            errorMessage: null,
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

    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const config = stubConfig();
    const ctx = buildCtx(db, config, `http://127.0.0.1:${port}`);
    const run = stubRun();
    ctx.repos.runs.claimRun({
      organizationId: run.organizationId,
      agentSessionId: run.agentSessionId,
      ownerLinearUserId: run.ownerLinearUserId,
      ownerConductorUserId: run.ownerConductorUserId,
      issueIdentifier: run.issueIdentifier,
      promptContext: run.promptContext,
      now: 1,
    });

    const result = await waitForWorkspaceReady(ctx, run, "ws-1");
    expect(result).toBe("failed");
    const stored = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId);
    expect(stored?.phase).toBe("failed");
  });

  test("fails immediately with detail on permanent status-read errors", async () => {
    let statusReads = 0;
    const server = Bun.serve({
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/v0/workspaces/ws-1/status") {
          statusReads += 1;
          return new Response("unauthorized", { status: 401 });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);
    const port = server.port;
    if (port === undefined) {
      throw new Error("test server missing port");
    }

    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const ctx = buildCtx(
      db,
      stubConfig({ conductorStatusTimeoutMs: 30 }),
      `http://127.0.0.1:${port}`,
    );
    const run = stubRun();
    ctx.repos.runs.claimRun({
      organizationId: run.organizationId,
      agentSessionId: run.agentSessionId,
      ownerLinearUserId: run.ownerLinearUserId,
      ownerConductorUserId: run.ownerConductorUserId,
      issueIdentifier: run.issueIdentifier,
      promptContext: run.promptContext,
      now: 1,
    });

    const result = await waitForWorkspaceReady(ctx, run, "ws-1");
    const stored = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId);

    expect(result).toBe("failed");
    expect(statusReads).toBe(1);
    expect(stored?.failureMessage).toContain("HTTP 401");
  });
});

describe("waitForProvisionedTarget", () => {
  test("does not read SQLite after shutdown closes it during a poll sleep", async () => {
    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const ctx = buildCtx(
      db,
      stubConfig({
        conductorStatusPollMs: 30,
        conductorStatusTimeoutMs: 1_000,
      }),
      "http://127.0.0.1",
    );
    ctx.repos.runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-shutdown",
      ownerLinearUserId: "owner",
      ownerConductorUserId: "conductor-owner",
      issueIdentifier: null,
      promptContext: "ctx",
      now: Date.now(),
    });

    const close = setTimeout(() => {
      ctx.shuttingDown = true;
      ctx.databaseClosed = true;
      db.close();
      const index = databases.indexOf(db);
      if (index >= 0) {
        databases.splice(index, 1);
      }
    }, 5);

    try {
      await expect(
        waitForProvisionedTarget(ctx, "org-1", "session-shutdown"),
      ).resolves.toBeNull();
    } finally {
      clearTimeout(close);
    }
  });

  test("waits for the configured provisioning timeout, not a two-second cap", async () => {
    const db = openDatabase({ path: ":memory:" });
    databases.push(db);
    const ctx = buildCtx(
      db,
      stubConfig({ conductorStatusTimeoutMs: 5_000 }),
      "http://127.0.0.1",
    );
    const realStart = Date.now();
    ctx.now = () => realStart + (Date.now() - realStart) * 100;
    ctx.repos.runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "session-wait",
      ownerLinearUserId: "owner",
      ownerConductorUserId: "conductor-owner",
      issueIdentifier: null,
      promptContext: "ctx",
      now: realStart,
    });

    const binding = setTimeout(() => {
      ctx.repos.runs.recordProvisionedTarget(
        "org-1",
        "session-wait",
        "ws-late",
        "cs-late",
        "https://conductor.build/ws-late",
        ctx.now(),
      );
    }, 30);

    try {
      const run = await waitForProvisionedTarget(ctx, "org-1", "session-wait");
      expect(run?.workspaceId).toBe("ws-late");
    } finally {
      clearTimeout(binding);
    }
  });
});
