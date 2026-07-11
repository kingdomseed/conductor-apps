import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
  waitForActivity,
} from "../harness/index.ts";

describe("scenario: restart recovery", () => {
  test("reboot after target bound resumes and completes the run", async () => {
    const harness = await startScenarioHarness({
      persistentDb: true,
      script: {
        // Hold in initializing so we can stop after target_bound/linked.
        readyAfterStatusReads: 1_000,
        workspaceStatuses: [
          {
            workspaceId: "ws-scenario-1",
            status: "initializing",
            lifecycleStep: "preparing",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
          },
        ],
        transcriptSnapshots: [[]],
      },
    });

    const agentSessionId = randomUUID();
    expect(
      (
        await postWebhook(
          harness.baseUrl,
          buildCreatedWebhook({
            organizationId: harness.identity.organizationId,
            agentSessionId,
            ownerId: harness.identity.ownerLinearUserId,
          }),
        )
      ).status,
    ).toBe(200);

    await harness.pumpUntil(
      () => {
        const run = harness.getRun(agentSessionId);
        return (
          run !== null &&
          run.workspaceId !== null &&
          (run.phase === "target_bound" ||
            run.phase === "linked" ||
            run.phase === "ready" ||
            run.phase === "turn_active")
        );
      },
      { label: "run did not bind a workspace before restart" },
    );

    const before = harness.getRun(agentSessionId);
    expect(before?.workspaceId).toBe(harness.identity.workspaceId);
    expect(before?.phase).not.toBe("complete");

    harness.conductor.setScript({
      workspaceStatuses: [
        {
          workspaceId: "ws-scenario-1",
          status: "ready",
          updatedAt: new Date().toISOString(),
          errorMessage: null,
        },
      ],
      sessionStatuses: [
        {
          workspaceId: "ws-scenario-1",
          sessionId: "sess-scenario-1",
          status: "idle",
          updatedAt: new Date().toISOString(),
          errorMessage: null,
          lastError: null,
        },
      ],
      transcriptSnapshots: [
        [],
        [
          finalAnswerTranscript({
            sessionId: "sess-scenario-1",
            sessionIndex: 1,
            text: "Recovered after restart.",
          }),
        ],
      ],
    });

    await harness.restart();

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "restart recovery did not complete",
    });

    expect(harness.getRun(agentSessionId)?.createCalls).toBe(1);
    const creates = harness.conductor.requests.filter(
      (request) => request.method === "POST" && request.path === "/v0/workspaces",
    );
    expect(creates).toHaveLength(1);

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("Recovered after restart."),
      { pump: () => harness.pump() },
    );
  });

  test("reboot with complete-phase pending follow-up dispatches it (F11)", async () => {
    const initial = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 1,
      text: "First turn done.",
      id: "initial-final",
    });
    const followup = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 3,
      text: "Follow-up after reboot.",
      id: "followup-final",
    });

    const harness = await startScenarioHarness({
      persistentDb: true,
      script: {
        workspaceStatuses: [
          {
            workspaceId: "ws-scenario-1",
            status: "ready",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
          },
        ],
        sessionStatuses: [
          {
            workspaceId: "ws-scenario-1",
            sessionId: "sess-scenario-1",
            status: "idle",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
            lastError: null,
          },
        ],
        transcriptSnapshots: [[], [initial]],
      },
    });

    const agentSessionId = randomUUID();
    expect(
      (
        await postWebhook(
          harness.baseUrl,
          buildCreatedWebhook({
            organizationId: harness.identity.organizationId,
            agentSessionId,
            ownerId: harness.identity.ownerLinearUserId,
          }),
        )
      ).status,
    ).toBe(200);

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "initial turn did not complete before follow-up",
    });

    // Simulate crash after prompted stored a durable pending turn, before dispatch.
    const queuedBody = "Continue after restart please.";
    const followMessageId = randomUUID();
    harness.app.ctx.repos.turns.createPendingTurn({
      organizationId: harness.identity.organizationId,
      agentSessionId,
      messageId: followMessageId,
      body: queuedBody,
      kind: "followup",
      now: Date.now(),
    });

    harness.conductor.setScript({
      workspaceStatuses: [
        {
          workspaceId: "ws-scenario-1",
          status: "ready",
          updatedAt: new Date().toISOString(),
          errorMessage: null,
        },
      ],
      sessionStatuses: [
        {
          workspaceId: "ws-scenario-1",
          sessionId: "sess-scenario-1",
          status: "idle",
          updatedAt: new Date().toISOString(),
          errorMessage: null,
          lastError: null,
        },
      ],
      transcriptSnapshots: [[initial], [initial, followup]],
    });

    await harness.restart();

    await harness.pumpUntil(
      () =>
        harness.linear.activities.some(
          (activity) =>
            activity.type === "response" &&
            activity.body.includes("Follow-up after reboot."),
        ),
      { label: "F11 pending follow-up was not dispatched after reboot" },
    );

    const followupMessage = harness.conductor.requests.find(
      (request) =>
        request.method === "POST" &&
        request.path.endsWith("/messages") &&
        request.body?.message === queuedBody,
    );
    expect(followupMessage).toBeDefined();
  });

  test("reboot with ready+sent turn resumes via turn_active (F12)", async () => {
    const harness = await startScenarioHarness({
      persistentDb: true,
      script: {
        workspaceStatuses: [
          {
            workspaceId: "ws-scenario-1",
            status: "ready",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
          },
        ],
        // Stay working so the poller does not complete before we crash.
        sessionStatuses: [
          {
            workspaceId: "ws-scenario-1",
            sessionId: "sess-scenario-1",
            status: "working",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
            lastError: null,
          },
        ],
        transcriptSnapshots: [[]],
      },
    });

    const agentSessionId = randomUUID();
    expect(
      (
        await postWebhook(
          harness.baseUrl,
          buildCreatedWebhook({
            organizationId: harness.identity.organizationId,
            agentSessionId,
            ownerId: harness.identity.ownerLinearUserId,
          }),
        )
      ).status,
    ).toBe(200);

    await harness.pumpUntil(
      () => harness.getRun(agentSessionId)?.phase === "turn_active",
      { label: "run did not reach turn_active before simulated crash window" },
    );

    // Simulate crash in the markSent→turn_active window by forcing phase back
    // to ready while leaving the sent turn durable.
    const orgId = harness.identity.organizationId;
    const sent = harness.app.ctx.repos.turns.getActiveTurn(orgId, agentSessionId);
    expect(sent).not.toBeNull();
    harness.app.ctx.db
      .query(
        `UPDATE runs SET phase = 'ready', updated_at = ? WHERE organization_id = ? AND agent_session_id = ?`,
      )
      .run(Date.now(), orgId, agentSessionId);
    expect(harness.getRun(agentSessionId)?.phase).toBe("ready");
    expect(
      harness.app.ctx.repos.turns.getActiveTurn(orgId, agentSessionId),
    ).not.toBeNull();

    harness.conductor.setScript({
      workspaceStatuses: [
        {
          workspaceId: "ws-scenario-1",
          status: "ready",
          updatedAt: new Date().toISOString(),
          errorMessage: null,
        },
      ],
      sessionStatuses: [
        {
          workspaceId: "ws-scenario-1",
          sessionId: "sess-scenario-1",
          status: "idle",
          updatedAt: new Date().toISOString(),
          errorMessage: null,
          lastError: null,
        },
      ],
      transcriptSnapshots: [
        [],
        [
          finalAnswerTranscript({
            sessionId: "sess-scenario-1",
            sessionIndex: 1,
            text: "Resumed sent turn.",
          }),
        ],
      ],
    });

    await harness.restart();

    expect(harness.getRun(agentSessionId)?.phase).toBe("turn_active");

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "F12 ready+sent recovery did not complete",
    });

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" && activity.body.includes("Resumed sent turn."),
      { pump: () => harness.pump() },
    );
  });
});
