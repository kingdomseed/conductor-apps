import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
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
import { handleLinearWebhook } from "../../src/http/webhooks.ts";
import { LinearTokenProvider } from "../../src/linear/tokens.ts";
import { OutboxRepository, OutboxWorker } from "../../src/outbox/index.ts";
import {
  createOutboxDispatcher,
  handleCreated,
  handlePrompted,
} from "../../src/runs/index.ts";
import type { AppContext } from "../../src/runs/types.ts";
import { OWNER_BOUND_REJECTION_BODY } from "../../src/runs/types.ts";

const WEBHOOK_SECRET = "test-webhook-signing-secret";
const TOKEN_KEY = "t".repeat(32);

const databases: Database[] = [];

function testDb(): Database {
  const db = openDatabase({ path: ":memory:" });
  databases.push(db);
  return db;
}

afterEach(() => {
  while (databases.length > 0) {
    databases.pop()?.close();
  }
});

function stubConfig(): AppConfig {
  return {
    linearOauthClientId: "cid",
    linearOauthClientSecret: "csecret",
    linearWebhookSigningSecret: WEBHOOK_SECRET,
    linearOrganizationId: "org-1",
    linearOwnerUserId: "user-owner",
    conductorApiKey: "ckey",
    routingMarkerSigningSecret: "r".repeat(32),
    tokenEncryptionKey: TOKEN_KEY,
    publicBaseUrl: "https://agent.example.com",
    port: 3131,
    dbPath: ":memory:",
    conductorInitialInstruction: "Work the task.",
    conductorStatusPollMs: 2000,
    conductorStatusTimeoutMs: 60_000,
    conductorSessionPollMs: 2000,
    conductorSessionTimeoutMs: 60_000,
    conductorBranch: undefined,
    outboxPollMs: 1000,
    conductorApiBaseUrl: undefined,
    linearGraphqlUrl: undefined,
    linearOauthTokenUrl: undefined,
  };
}

function buildCtx(db: Database): AppContext {
  const config = stubConfig();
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
    conductor: new ConductorClient({ apiKey: "unused" }),
    conductorOwnerUserId: "conductor-owner",
    tokens,
    outboxWorker,
    version: "0.1.0",
    now: () => Date.now(),
    shuttingDown: false,
  };
}

function sign(body: string): string {
  return createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
}

function webhookRequest(body: unknown, signature?: string | null): Request {
  const raw = JSON.stringify(body);
  const headers = new Headers({
    "content-type": "application/json",
    "linear-delivery": randomUUID(),
  });
  if (signature !== null) {
    headers.set("linear-signature", signature ?? sign(raw));
  }
  return new Request("http://localhost/webhooks/linear", {
    method: "POST",
    headers,
    body: raw,
  });
}

describe("handleLinearWebhook", () => {
  test("rejects an invalid signature with 401", async () => {
    const ctx = buildCtx(testDb());
    const body = {
      action: "created",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookTimestamp: Date.now(),
      agentSession: { id: "sess-1", creatorId: "user-owner" },
      promptContext: "hello",
    };
    const response = await handleLinearWebhook(
      ctx,
      webhookRequest(body, "ab".repeat(32)),
    );
    expect(response.status).toBe(401);
    const json = (await response.json()) as { ok: boolean };
    expect(json.ok).toBe(false);
  });

  test("records non-AgentSessionEvent and returns 200", async () => {
    const ctx = buildCtx(testDb());
    const body = {
      action: "create",
      type: "Issue",
      organizationId: "org-1",
      webhookTimestamp: Date.now(),
    };
    const response = await handleLinearWebhook(ctx, webhookRequest(body));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { outcome: string };
    expect(json.outcome).toBe("ignored-non-agent-session-event");
  });

  test("signed payload without type is ignored with 200", async () => {
    const ctx = buildCtx(testDb());
    const body = {
      action: "created",
      organizationId: "org-1",
      webhookTimestamp: Date.now(),
      agentSession: { id: "sess-1", creatorId: "user-owner" },
      promptContext: "hello",
    };
    const response = await handleLinearWebhook(ctx, webhookRequest(body));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { outcome: string };
    expect(json.outcome).toBe("ignored-non-agent-session-event");
  });

  test("duplicate prompted delivery is a no-op (same outcome)", async () => {
    const db = testDb();
    const ctx = buildCtx(db);
    const now = Date.now();

    await ctx.repos.installations.save(
      {
        organizationId: "org-1",
        organizationName: "Org",
        appUserId: "app-user",
        appUserName: "App",
      },
      {
        accessToken: "access",
        refreshToken: "refresh",
        tokenType: "Bearer",
        scopes: "read,write",
        expiresAt: now + 60_000,
      },
      now,
    );

    ctx.repos.runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "sess-1",
      ownerLinearUserId: "user-owner",
      ownerConductorUserId: "conductor-owner",
      promptContext: "ctx",
      issueId: "issue-test",
      issueIdentifier: "TOM-1",
      now,
    });
    // Advance to complete so owner follow-up is accepted.
    for (const phase of [
      "acknowledged",
      "target_bound",
      "linked",
      "ready",
      "turn_active",
      "complete",
    ] as const) {
      ctx.repos.runs.advanceRunPhase("org-1", "sess-1", phase, now);
    }
    ctx.repos.runs.recordProvisionedTarget(
      "org-1",
      "sess-1",
      "ws-1",
      "cs-1",
      "https://conductor.build/ws-1",
      now,
    );

    const activityId = randomUUID();
    const body = {
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookTimestamp: Date.now(),
      agentSession: { id: "sess-1", creatorId: "user-owner" },
      agentActivity: {
        id: activityId,
        userId: "intruder",
        content: { body: "hi from stranger" },
      },
      promptContext: null,
    };

    const first = await handleLinearWebhook(ctx, webhookRequest(body));
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { outcome: string };
    expect(firstJson.outcome).toBe("prompted-rejected-different-user");

    const second = await handleLinearWebhook(ctx, webhookRequest(body));
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { outcome: string };
    expect(secondJson.outcome).toBe("duplicate:prompted-rejected-different-user");

    // Rejection outbox row is ensured once (idempotent external_id).
    const pending = ctx.repos.outbox.listPending(Date.now() + 1_000);
    const rejections = pending.filter((item) => item.kind === "rejection");
    expect(rejections.length).toBe(1);
    const payload = JSON.parse(rejections[0]?.payloadJson ?? "{}") as { body?: string };
    expect(payload.body).toBe(OWNER_BOUND_REJECTION_BODY);
  });
});

describe("handlePrompted owner binding", () => {
  test("rejects non-owner and enqueues a single rejection activity", () => {
    const db = testDb();
    const ctx = buildCtx(db);
    const now = Date.now();
    ctx.repos.runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "sess-2",
      ownerLinearUserId: "user-owner",
      ownerConductorUserId: "conductor-owner",
      promptContext: "ctx",
      issueId: "issue-test",
      issueIdentifier: null,
      now,
    });
    for (const phase of [
      "acknowledged",
      "target_bound",
      "linked",
      "ready",
      "turn_active",
      "complete",
    ] as const) {
      ctx.repos.runs.advanceRunPhase("org-1", "sess-2", phase, now);
    }

    const activityId = randomUUID();
    const result = handlePrompted(ctx, {
      kind: "prompted",
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookId: null,
      webhookTimestamp: now,
      agentSessionId: "sess-2",
      creatorId: "user-owner",
      issueId: null,
      issueIdentifier: null,
      promptContext: null,
      agentActivityId: activityId,
      agentActivityUserId: "intruder",
      agentActivityBody: "hello",
      agentActivitySignal: null,
    });
    expect(result.outcome).toBe("prompted-rejected-different-user");

    const again = handlePrompted(ctx, {
      kind: "prompted",
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookId: null,
      webhookTimestamp: now,
      agentSessionId: "sess-2",
      creatorId: "user-owner",
      issueId: null,
      issueIdentifier: null,
      promptContext: null,
      agentActivityId: activityId,
      agentActivityUserId: "intruder",
      agentActivityBody: "hello",
      agentActivitySignal: null,
    });
    expect(again.outcome).toBe("duplicate:prompted-rejected-different-user");
  });

  test("empty owner prompt enqueues a visible response", () => {
    const db = testDb();
    const ctx = buildCtx(db);
    const now = Date.now();
    ctx.repos.runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "sess-empty",
      ownerLinearUserId: "user-owner",
      ownerConductorUserId: "conductor-owner",
      promptContext: "ctx",
      issueId: "issue-test",
      issueIdentifier: null,
      now,
    });
    for (const phase of [
      "acknowledged",
      "target_bound",
      "linked",
      "ready",
      "turn_active",
      "complete",
    ] as const) {
      ctx.repos.runs.advanceRunPhase("org-1", "sess-empty", phase, now);
    }

    const result = handlePrompted(ctx, {
      kind: "prompted",
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookId: null,
      webhookTimestamp: now,
      agentSessionId: "sess-empty",
      creatorId: "user-owner",
      issueId: null,
      issueIdentifier: null,
      promptContext: null,
      agentActivityId: randomUUID(),
      agentActivityUserId: "user-owner",
      agentActivityBody: "   ",
      agentActivitySignal: null,
    });
    expect(result.outcome).toBe("prompted-rejected-invalid-activity");

    const responses = ctx.repos.outbox
      .listPending(now + 1_000)
      .filter((item) => item.kind === "response");
    expect(responses.length).toBe(1);
    expect(responses[0]?.payloadJson).toContain("empty");
  });

  test("prompted without a run enqueues a visible response", () => {
    const ctx = buildCtx(testDb());
    const now = Date.now();
    const result = handlePrompted(ctx, {
      kind: "prompted",
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookId: null,
      webhookTimestamp: now,
      agentSessionId: "sess-missing",
      creatorId: "user-owner",
      issueId: null,
      issueIdentifier: null,
      promptContext: null,
      agentActivityId: randomUUID(),
      agentActivityUserId: "user-owner",
      agentActivityBody: "follow up",
      agentActivitySignal: null,
    });
    expect(result.outcome).toBe("prompted-rejected-missing-run");
    const responses = ctx.repos.outbox
      .listPending(now + 1_000)
      .filter((item) => item.kind === "response");
    expect(responses.length).toBe(1);
    expect(responses[0]?.payloadJson).toContain("No Conductor run exists");
  });
});

describe("handleCreated missing creator", () => {
  test("enqueues a visible error when the install exists", async () => {
    const db = testDb();
    const ctx = buildCtx(db);
    const now = Date.now();
    await ctx.repos.installations.save(
      {
        organizationId: "org-1",
        organizationName: "Org",
        appUserId: "app-user",
        appUserName: "App",
      },
      {
        accessToken: "access",
        refreshToken: "refresh",
        tokenType: "Bearer",
        scopes: "read,write",
        expiresAt: now + 60_000,
      },
      now,
    );

    const result = await handleCreated(ctx, {
      kind: "created",
      action: "created",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookId: null,
      webhookTimestamp: now,
      agentSessionId: "sess-no-creator",
      creatorId: null,
      issueId: "issue-tom-1",
      issueIdentifier: "TOM-1",
      promptContext: "ctx",
    });
    expect(result.outcome).toBe("created-rejected-missing-owner");

    const errors = ctx.repos.outbox
      .listPending(now + 1_000)
      .filter((item) => item.kind === "error");
    expect(errors.length).toBe(1);
    expect(errors[0]?.payloadJson).toContain("omitted the Agent Session creator");
  });
});

describe("handleCreated fast path (F1)", () => {
  test("does not call Linear readAgentSession before returning", async () => {
    const db = testDb();
    const ctx = buildCtx(db);
    const now = Date.now();
    await ctx.repos.installations.save(
      {
        organizationId: "org-1",
        organizationName: "Org",
        appUserId: "app-user",
        appUserName: "App",
      },
      {
        accessToken: "access",
        refreshToken: "refresh",
        tokenType: "Bearer",
        scopes: "read,write",
        expiresAt: now + 60_000,
      },
      now,
    );

    let getClientCalls = 0;
    const tokens = ctx.tokens;
    const originalGetClient = tokens.getClient.bind(tokens);
    tokens.getClient = async (organizationId: string) => {
      getClientCalls += 1;
      return originalGetClient(organizationId);
    };

    const result = await handleCreated(ctx, {
      kind: "created",
      action: "created",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookId: null,
      webhookTimestamp: now,
      agentSessionId: "sess-fast",
      creatorId: "user-owner",
      issueId: "issue-tom-1",
      issueIdentifier: "TOM-1",
      promptContext: "ctx",
    });

    expect(result.outcome).toBe("created-accepted");
    expect(getClientCalls).toBe(0);
    expect(ctx.repos.runs.getRun("org-1", "sess-fast")?.phase).toBe("claimed");
    // Prevent background provision from writing after the test DB closes.
    ctx.shuttingDown = true;
  });
});
