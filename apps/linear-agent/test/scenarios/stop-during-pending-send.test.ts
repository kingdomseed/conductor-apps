import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  buildPromptedWebhook,
  createControllableGate,
  postWebhook,
  startScenarioHarness,
  waitUntil,
} from "../harness/index.ts";

function sessionMessageCreateCount(
  requests: Array<{ method: string; path: string }>,
  sessionId: string,
): number {
  const path = `/v0/sessions/${sessionId}/messages`;
  return requests.filter((r) => r.method === "POST" && r.path === path).length;
}

describe("scenario: stop during pending initial send", () => {
  test("owner stop while listSessionMessages is parked must not POST the turn", async () => {
    const messagesGate = createControllableGate();
    const harness = await startScenarioHarness({
      script: {
        listSessionMessagesGate: messagesGate,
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
            status: "working",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
            lastError: null,
          },
        ],
      },
    });

    const agentSessionId = randomUUID();
    try {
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

      // Provision reaches ready → startInitialTurn → sendTurnPrompt parks on list messages.
      await waitUntil(() => messagesGate.waiterCount() > 0, {
        attempts: 800,
        label: "sendTurnPrompt did not park on listSessionMessages",
      });

      expect(harness.getRun(agentSessionId)?.phase).toBe("ready");
      expect(
        sessionMessageCreateCount(harness.conductor.requests, harness.identity.sessionId),
      ).toBe(0);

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
      expect(stop.status).toBe(200);
      expect(await stop.json()).toMatchObject({ outcome: "prompted-stop-accepted" });

      await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "failed", {
        label: "owner stop did not fail the run while initial send was parked",
      });
      expect(harness.getRun(agentSessionId)?.failureMessage).toBe("Stopped by owner.");
    } finally {
      messagesGate.release();
    }

    await waitUntil(() => messagesGate.waiterCount() === 0, {
      label: "messages gate waiters did not drain after release",
    });
    await Bun.sleep(50);
    await harness.pump();

    expect(
      sessionMessageCreateCount(harness.conductor.requests, harness.identity.sessionId),
    ).toBe(0);
    expect(harness.conductor.messageCount()).toBe(0);
    expect(harness.getRun(agentSessionId)?.phase).toBe("failed");
  });

  test("owner stop waits for an in-flight message POST before canceling", async () => {
    const createGate = createControllableGate();
    const harness = await startScenarioHarness({
      script: {
        createMessageGate: createGate,
        workspaceStatuses: [
          {
            workspaceId: "ws-scenario-1",
            status: "ready",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
          },
        ],
      },
    });
    const agentSessionId = randomUUID();
    const messagePath = `/v0/sessions/${harness.identity.sessionId}/messages`;
    const cancelPath = `/v0/sessions/${harness.identity.sessionId}/cancel`;

    try {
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
      await waitUntil(() => createGate.waiterCount() === 1, {
        label: "initial message POST did not enter the controlled in-flight window",
      });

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
      expect(stop.status).toBe(200);
      expect(harness.getRun(agentSessionId)?.phase).toBe("failed");

      await harness.app.controlWorker.tick();
      expect(
        harness.conductor.requests.filter(
          (request) => request.method === "POST" && request.path === cancelPath,
        ),
      ).toHaveLength(0);
    } finally {
      createGate.release();
    }

    await waitUntil(() => createGate.waiterCount() === 0, {
      label: "message POST did not settle after gate release",
    });
    await harness.pumpUntil(
      () =>
        harness.conductor.requests.some(
          (request) => request.method === "POST" && request.path === cancelPath,
        ),
      { label: "cancellation did not run after the in-flight POST settled" },
    );

    const messageIndex = harness.conductor.requests.findIndex(
      (request) => request.method === "POST" && request.path === messagePath,
    );
    const cancelIndex = harness.conductor.requests.findIndex(
      (request) => request.method === "POST" && request.path === cancelPath,
    );
    expect(messageIndex).toBeGreaterThanOrEqual(0);
    expect(cancelIndex).toBeGreaterThan(messageIndex);
    expect(harness.conductor.messageCount()).toBe(1);
  });
});
