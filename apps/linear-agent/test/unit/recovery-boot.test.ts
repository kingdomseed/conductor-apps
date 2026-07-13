import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  ConductorClient,
  conductorMessageReceiptSchema,
} from "@conductor-apps/conductor-client";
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
import { LinearTokenProvider } from "../../src/linear/tokens.ts";
import { OutboxRepository, OutboxWorker } from "../../src/outbox/index.ts";
import {
  createOutboxDispatcher,
  provisionRun,
  recoverOnBoot,
} from "../../src/runs/index.ts";
import type { AppContext } from "../../src/runs/types.ts";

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
    linearWebhookSigningSecret: "w".repeat(32),
    linearOrganizationId: "org-1",
    linearOwnerUserId: "user-owner",
    conductorApiKey: "ckey",
    conductorProjectId: "proj",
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
    conductorAllowInsecureHttpForTests: false,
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
    databaseClosed: false,
  };
}

function seedReadyRun(ctx: AppContext, agentSessionId: string, now: number): void {
  ctx.repos.runs.claimRun({
    organizationId: "org-1",
    agentSessionId,
    ownerLinearUserId: "user-owner",
    ownerConductorUserId: "conductor-owner",
    promptContext: "ctx",
    issueIdentifier: null,
    now,
  });
  for (const phase of ["acknowledged", "target_bound", "linked", "ready"] as const) {
    ctx.repos.runs.advanceRunPhase("org-1", agentSessionId, phase, now);
  }
  ctx.repos.runs.recordProvisionedTarget(
    "org-1",
    agentSessionId,
    "ws-1",
    "cs-1",
    "https://conductor.build/ws-1",
    now,
  );
}

describe("recoverOnBoot", () => {
  test("advances ready runs stuck with a sent turn to turn_active (F12)", () => {
    const ctx = buildCtx(testDb());
    const now = Date.now();
    seedReadyRun(ctx, "sess-sent", now);
    ctx.repos.turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "sess-sent",
      messageId: "msg-1",
      body: "initial",
      kind: "initial",
      now,
      replaceExistingPending: false,
    });
    ctx.repos.turns.markDispatching({
      organizationId: "org-1",
      agentSessionId: "sess-sent",
      messageId: "msg-1",
      baselineSessionIndex: 0,
      now,
    });
    ctx.repos.turns.markSent({
      organizationId: "org-1",
      agentSessionId: "sess-sent",
      messageId: "msg-1",
      now,
    });

    const result = recoverOnBoot(ctx);
    expect(result.resumed).toBeGreaterThanOrEqual(1);
    expect(ctx.repos.runs.getRun("org-1", "sess-sent")?.phase).toBe("turn_active");
  });

  test("dispatches pending follow-ups on complete runs (F11)", async () => {
    const ctx = buildCtx(testDb());
    const now = Date.now();
    seedReadyRun(ctx, "sess-complete", now);
    ctx.repos.runs.advanceRunPhase("org-1", "sess-complete", "turn_active", now);
    ctx.repos.runs.advanceRunPhase("org-1", "sess-complete", "complete", now);

    ctx.repos.turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "sess-complete",
      messageId: "follow-1",
      body: "please continue",
      kind: "followup",
      now,
    });

    let dispatched = false;
    spyOn(ctx.conductor.messages, "listAll").mockResolvedValue([]);
    spyOn(ctx.conductor.messages, "create").mockImplementation(async (input) => {
      dispatched = true;
      expect(input.messageId).toBe("follow-1");
      return conductorMessageReceiptSchema.parse({
        messageId: input.messageId,
        state: "queued",
      });
    });

    const result = recoverOnBoot(ctx);
    expect(result.resumed).toBeGreaterThanOrEqual(1);

    for (let i = 0; i < 40 && !dispatched; i += 1) {
      await Bun.sleep(5);
    }
    expect(dispatched).toBe(true);
  });

  test("advances complete runs stuck with a sent turn to turn_active (F12)", () => {
    const ctx = buildCtx(testDb());
    const now = Date.now();
    seedReadyRun(ctx, "sess-complete-sent", now);
    ctx.repos.runs.advanceRunPhase("org-1", "sess-complete-sent", "turn_active", now);
    ctx.repos.runs.advanceRunPhase("org-1", "sess-complete-sent", "complete", now);

    ctx.repos.turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "sess-complete-sent",
      messageId: "msg-follow",
      body: "follow",
      kind: "followup",
      now,
    });
    ctx.repos.turns.markDispatching({
      organizationId: "org-1",
      agentSessionId: "sess-complete-sent",
      messageId: "msg-follow",
      baselineSessionIndex: 2,
      now,
    });
    ctx.repos.turns.markSent({
      organizationId: "org-1",
      agentSessionId: "sess-complete-sent",
      messageId: "msg-follow",
      now,
    });

    recoverOnBoot(ctx);
    expect(ctx.repos.runs.getRun("org-1", "sess-complete-sent")?.phase).toBe(
      "turn_active",
    );
  });
});

describe("provisionRun race recovery", () => {
  test("advances a ready run with an already-sent initial turn", async () => {
    const ctx = buildCtx(testDb());
    const now = Date.now();
    seedReadyRun(ctx, "sess-live-sent", now);
    ctx.repos.turns.createPendingTurn({
      organizationId: "org-1",
      agentSessionId: "sess-live-sent",
      messageId: "msg-live",
      body: "initial",
      kind: "initial",
      now,
      replaceExistingPending: false,
    });
    ctx.repos.turns.markDispatching({
      organizationId: "org-1",
      agentSessionId: "sess-live-sent",
      messageId: "msg-live",
      baselineSessionIndex: 0,
      now,
    });
    ctx.repos.turns.markSent({
      organizationId: "org-1",
      agentSessionId: "sess-live-sent",
      messageId: "msg-live",
      now,
    });

    await provisionRun(ctx, {
      organizationId: "org-1",
      agentSessionId: "sess-live-sent",
    });

    expect(ctx.repos.runs.getRun("org-1", "sess-live-sent")?.phase).toBe("turn_active");
  });
});
