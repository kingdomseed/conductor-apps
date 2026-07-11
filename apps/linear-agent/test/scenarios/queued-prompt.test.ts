import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  buildPromptedWebhook,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
} from "../harness/index.ts";

describe("scenario: queued owner prompt", () => {
  test("owner prompt while turn_active is queued and runs after completion", async () => {
    const initial = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 1,
      text: "First turn done.",
      id: "initial-final",
    });
    const queued = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 3,
      text: "Queued follow-up done.",
      id: "queued-final",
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
        // Stay working until we explicitly flip transcript + idle after queueing.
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
      { label: "run did not become turn_active" },
    );

    const messagesAtActive = harness.conductor.messageCount();
    expect(messagesAtActive).toBe(1);

    const queuedBody = "Please continue after the current turn.";
    const queuedResponse = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: randomUUID(),
        body: queuedBody,
      }),
    );
    expect(await queuedResponse.json()).toMatchObject({
      outcome: "prompted-owner-queued",
    });

    // Still only the initial Conductor message — queued, not dropped or sent early.
    await harness.pump();
    expect(harness.conductor.messageCount()).toBe(messagesAtActive);
    expect(
      harness.app.ctx.repos.turns.getPendingTurn(
        harness.identity.organizationId,
        agentSessionId,
      ),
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
      transcriptSnapshots: [[initial], [initial], [initial, queued]],
    });

    await harness.pumpUntil(
      () =>
        harness.conductor.messageCount() > messagesAtActive &&
        harness.getRun(agentSessionId)?.phase === "complete" &&
        harness.linear.activities.some(
          (activity) =>
            activity.type === "response" &&
            activity.body.includes("Queued follow-up done."),
        ),
      { label: "queued follow-up did not complete" },
    );

    const followup = harness.conductor.requests.find(
      (request) =>
        request.method === "POST" &&
        request.path.endsWith("/messages") &&
        request.body?.message === queuedBody,
    );
    expect(followup).toBeDefined();
  });
});
