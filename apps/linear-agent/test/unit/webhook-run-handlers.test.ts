import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { handleCreated, handlePrompted } from "../../src/runs/index.ts";
import { buildCtx, closeTestDatabases, testDb } from "./webhook-test-context.ts";

afterEach(closeTestDatabases);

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
