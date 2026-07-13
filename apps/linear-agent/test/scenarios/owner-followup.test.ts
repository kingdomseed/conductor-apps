import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  buildPromptedWebhook,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
  waitForActivity,
} from "../harness/index.ts";

describe("scenario: owner follow-up", () => {
  test("ambiguous 500 follow-up is reconciled before the same id is submitted again", async () => {
    const initial = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 1,
      text: "Initial complete.",
      id: "initial-final",
    });
    const followup = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 3,
      text: "Recovered follow-up complete.",
      id: "recovered-followup-final",
    });
    const harness = await startScenarioHarness({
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
        transcriptSnapshots: [[], [initial], [initial], [initial], [initial, followup]],
        createMessageStatuses: [201, 500, 201],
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
      label: "initial turn did not complete",
    });

    expect(
      (
        await postWebhook(
          harness.baseUrl,
          buildPromptedWebhook({
            organizationId: harness.identity.organizationId,
            agentSessionId,
            userId: harness.identity.ownerLinearUserId,
            activityId: randomUUID(),
            body: "Recover this follow-up after an ambiguous delivery.",
          }),
        )
      ).status,
    ).toBe(200);

    const messagePath = `/v0/sessions/${harness.identity.sessionId}/messages`;
    await harness.pumpUntil(
      () =>
        harness.conductor.requests.filter(
          (request) => request.method === "POST" && request.path === messagePath,
        ).length >= 3,
      { label: "ambiguous follow-up was not reconciled and resubmitted" },
    );
    const messagePosts = harness.conductor.requests.filter(
      (request) => request.method === "POST" && request.path === messagePath,
    );
    expect(messagePosts.at(-2)?.body?.messageId).toBe(
      messagePosts.at(-1)?.body?.messageId,
    );
    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "reconciled follow-up did not complete",
    });
    await harness.flushOutbox();

    expect(
      harness.linear.activities.some(
        (activity) =>
          activity.type === "response" && activity.body.includes("Initial complete."),
      ),
    ).toBeTrue();
    expect(harness.getRun(agentSessionId)?.failureMessage).toBeNull();
    expect(
      harness.linear.activities.some(
        (activity) =>
          activity.type === "response" &&
          activity.body.includes("Recovered follow-up complete."),
      ),
    ).toBeTrue();
    expect(
      harness.linear.activities.some((activity) => activity.type === "error"),
    ).toBeFalse();
  });

  test("owner prompted while idle → message forwarded and response written back", async () => {
    const initial = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 1,
      text: "Initial complete.",
      id: "initial-final",
    });
    const followup = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 3,
      text: "Owner follow-up complete.",
      id: "followup-final",
    });

    const harness = await startScenarioHarness({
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
        transcriptSnapshots: [[], [initial], [initial], [initial, followup]],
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
      label: "initial turn did not complete",
    });

    const messagesBefore = harness.conductor.messageCount();
    const activityId = randomUUID();
    const prompted = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId,
        body: "Owner follow-up from current schema.",
      }),
    );
    expect(await prompted.json()).toMatchObject({
      outcome: "prompted-owner-accepted",
    });

    await harness.pumpUntil(
      () =>
        harness.conductor.messageCount() > messagesBefore &&
        harness.getRun(agentSessionId)?.phase === "complete",
      { label: "owner follow-up did not complete" },
    );

    const followupMessage = harness.conductor.requests.find(
      (request) =>
        request.method === "POST" &&
        request.path.endsWith("/messages") &&
        request.body?.message === "Owner follow-up from current schema.",
    );
    expect(followupMessage).toBeDefined();

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("Owner follow-up complete."),
      { pump: () => harness.pump() },
    );
  });

  test("duplicate accepted prompt resumes a durable pending turn", async () => {
    const initial = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 1,
      text: "Initial complete.",
      id: "initial-final",
    });
    const followup = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 3,
      text: "Recovered follow-up complete.",
      id: "followup-final",
    });
    const harness = await startScenarioHarness({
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
    await postWebhook(
      harness.baseUrl,
      buildCreatedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        ownerId: harness.identity.ownerLinearUserId,
      }),
    );
    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "initial turn did not complete",
    });

    const activityId = randomUUID();
    const body = "Resume this persisted follow-up.";
    harness.app.ctx.repos.turns.createPendingTurn({
      organizationId: harness.identity.organizationId,
      agentSessionId,
      messageId: randomUUID(),
      body,
      now: Date.now(),
    });
    harness.app.ctx.repos.processedEvents.saveOutcome(
      harness.identity.organizationId,
      `prompted:${activityId}`,
      "prompted-owner-accepted",
      Date.now(),
    );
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

    const duplicate = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId,
        body,
      }),
    );
    expect(await duplicate.json()).toMatchObject({
      outcome: "duplicate:prompted-owner-accepted",
    });

    await harness.pumpUntil(
      () =>
        harness.conductor.requests.some(
          (request) =>
            request.method === "POST" &&
            request.path.endsWith("/messages") &&
            request.body?.message === body,
        ),
      { label: "duplicate delivery did not resume its pending turn" },
    );
  });
});
