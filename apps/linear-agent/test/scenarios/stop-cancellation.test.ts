import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  buildPromptedWebhook,
  postWebhook,
  startScenarioHarness,
} from "../harness/index.ts";

function workingStatus() {
  return {
    workspaceId: "ws-scenario-1",
    sessionId: "sess-scenario-1",
    status: "working" as const,
    updatedAt: new Date().toISOString(),
    errorMessage: null,
    lastError: null,
  };
}

function idleStatus() {
  return {
    ...workingStatus(),
    status: "idle" as const,
  };
}

function stoppedResponses(
  activities: Array<{ type: string; body: string }>,
): Array<{ type: string; body: string }> {
  return activities.filter(
    (activity) =>
      activity.type === "response" &&
      activity.body.includes("will not send further work"),
  );
}

describe("scenario: durable Conductor cancellation", () => {
  test("does not acknowledge Stop until Conductor reports idle", async () => {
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
        sessionStatuses: [workingStatus()],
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
      { label: "run did not become active before Stop" },
    );

    harness.conductor.setScript({
      cancelSessionStatuses: ["working"],
      sessionStatuses: [workingStatus(), idleStatus()],
    });
    const activityId = randomUUID();
    const stopPayload = buildPromptedWebhook({
      organizationId: harness.identity.organizationId,
      agentSessionId,
      userId: harness.identity.ownerLinearUserId,
      activityId,
      body: "",
      signal: "stop",
    });
    expect((await postWebhook(harness.baseUrl, stopPayload)).status).toBe(200);

    await harness.pump();
    expect(stoppedResponses(harness.linear.activities)).toHaveLength(0);
    expect(harness.getRun(agentSessionId)?.cancellationSentAt).not.toBeNull();
    expect(harness.getRun(agentSessionId)?.cancellationCompletedAt).toBeNull();

    await Bun.sleep(55);
    await harness.pump();
    expect(stoppedResponses(harness.linear.activities)).toHaveLength(0);

    await Bun.sleep(105);
    await harness.pump();
    await harness.pump();
    expect(harness.getRun(agentSessionId)?.cancellationCompletedAt).not.toBeNull();
    expect(stoppedResponses(harness.linear.activities)).toHaveLength(1);

    const duplicate = await postWebhook(harness.baseUrl, stopPayload);
    expect(await duplicate.json()).toMatchObject({
      outcome: "duplicate:prompted-stop-accepted",
    });
    await harness.pump();
    expect(stoppedResponses(harness.linear.activities)).toHaveLength(1);
    expect(
      harness.conductor.requests.filter(
        (request) =>
          request.method === "POST" &&
          request.path === `/v0/sessions/${harness.identity.sessionId}/cancel`,
      ),
    ).toHaveLength(1);
  });

  test("retries a persisted cancellation after restart and acknowledges once", async () => {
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
        sessionStatuses: [workingStatus()],
        transcriptSnapshots: [[]],
        cancelSessionHttpStatuses: [500],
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
      { label: "run did not become active before restart Stop" },
    );

    expect(
      (
        await postWebhook(
          harness.baseUrl,
          buildPromptedWebhook({
            organizationId: harness.identity.organizationId,
            agentSessionId,
            userId: harness.identity.ownerLinearUserId,
            activityId: randomUUID(),
            body: "stop",
          }),
        )
      ).status,
    ).toBe(200);
    await harness.pump();
    expect(harness.getRun(agentSessionId)?.cancellationAttempts).toBe(1);
    expect(stoppedResponses(harness.linear.activities)).toHaveLength(0);

    await harness.restart(() => {
      harness.conductor.setScript({
        cancelSessionStatuses: ["idle"],
        sessionStatuses: [idleStatus()],
      });
    });
    await Bun.sleep(55);
    await harness.pumpUntil(
      () => harness.getRun(agentSessionId)?.cancellationCompletedAt !== null,
      { label: "persisted cancellation did not resume after restart" },
    );
    await harness.flushOutbox();

    expect(stoppedResponses(harness.linear.activities)).toHaveLength(1);
    expect(
      harness.conductor.requests.filter(
        (request) =>
          request.method === "POST" &&
          request.path === `/v0/sessions/${harness.identity.sessionId}/cancel`,
      ),
    ).toHaveLength(2);
  });
});
