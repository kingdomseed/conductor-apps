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

describe("scenario: stop command", () => {
  test("stop acknowledges and halts the run", async () => {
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
        transcriptSnapshots: [
          [],
          [
            finalAnswerTranscript({
              sessionId: "sess-scenario-1",
              sessionIndex: 1,
              text: "Ready for stop.",
            }),
          ],
        ],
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
      label: "setup turn did not complete",
    });

    const messagesBefore = harness.conductor.messageCount();
    const stop = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: randomUUID(),
        body: "stop",
      }),
    );
    expect(await stop.json()).toMatchObject({ outcome: "prompted-stop-accepted" });

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "failed", {
      label: "stop did not fail the run",
    });

    expect(harness.getRun(agentSessionId)?.failureMessage).toBe("Stopped by owner.");
    expect(harness.conductor.messageCount()).toBe(messagesBefore);

    const ack = await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("will not send further work"),
      { pump: () => harness.pump() },
    );
    expect(ack.body).toContain("Stopped");
  });

  test("stop signal with empty body acknowledges and halts the run", async () => {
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
        transcriptSnapshots: [
          [],
          [
            finalAnswerTranscript({
              sessionId: "sess-scenario-1",
              sessionIndex: 1,
              text: "Ready for stop signal.",
            }),
          ],
        ],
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
      label: "setup turn did not complete",
    });

    const messagesBefore = harness.conductor.messageCount();
    const stop = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: randomUUID(),
        body: "",
        signal: "stop",
      }),
    );
    expect(await stop.json()).toMatchObject({ outcome: "prompted-stop-accepted" });

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "failed", {
      label: "stop signal did not fail the run",
    });

    expect(harness.getRun(agentSessionId)?.failureMessage).toBe("Stopped by owner.");
    expect(harness.conductor.messageCount()).toBe(messagesBefore);

    const ack = await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("will not send further work"),
      { pump: () => harness.pump() },
    );
    expect(ack.body).toContain("Stopped");
  });

  test("stop during an active turn cancels Conductor and halts without further messages", async () => {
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
        // Stay working with no final answer so the run remains turn_active.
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

    const messagesAtStop = harness.conductor.messageCount();
    const stop = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: randomUUID(),
        body: "",
        signal: "stop",
      }),
    );
    expect(await stop.json()).toMatchObject({ outcome: "prompted-stop-accepted" });

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "failed", {
      label: "active-turn stop did not fail the run",
    });

    expect(harness.getRun(agentSessionId)?.failureMessage).toBe("Stopped by owner.");

    await harness.pump();
    expect(harness.conductor.messageCount()).toBe(messagesAtStop);
    expect(
      harness.conductor.requests.filter(
        (request) =>
          request.method === "POST" &&
          request.path === `/v0/sessions/${harness.identity.sessionId}/cancel`,
      ),
    ).toHaveLength(1);

    const ack = await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("will not send further work"),
      { pump: () => harness.pump() },
    );
    expect(ack.body).toContain("Stopped");
  });
});
