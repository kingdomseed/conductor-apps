import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  buildPromptedWebhook,
  createControllableGate,
  finalAnswerTranscript,
  postWebhook,
  type ScenarioScript,
  startScenarioHarness,
  waitUntil,
} from "../harness/index.ts";

async function startCompletedRun(
  gates: Pick<ScenarioScript, "createMessageGate" | "listSessionMessagesGate">,
) {
  const initial = finalAnswerTranscript({
    sessionId: "sess-scenario-1",
    sessionIndex: 1,
    text: "Initial complete.",
    id: "initial-final",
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
      ...gates,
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
  return { agentSessionId, harness };
}

describe("scenario: rapid owner follow-ups", () => {
  test("a newer prompt does not delete the pending turn being dispatched", async () => {
    const messagesGate = createControllableGate();
    messagesGate.release();
    const { agentSessionId, harness } = await startCompletedRun({
      listSessionMessagesGate: messagesGate,
    });

    messagesGate.reset();
    const first = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: randomUUID(),
        body: "first rapid follow-up",
      }),
    );
    expect(await first.json()).toMatchObject({ outcome: "prompted-owner-accepted" });
    await waitUntil(() => messagesGate.waiterCount() === 1, {
      label: "first dispatcher did not park",
    });

    const second = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: randomUUID(),
        body: "second rapid follow-up",
      }),
    );
    expect(await second.json()).toMatchObject({ outcome: "prompted-owner-accepted" });
    await waitUntil(() => messagesGate.waiterCount() === 2, {
      label: "second dispatcher did not park",
    });

    messagesGate.release();
    await waitUntil(() => harness.getRun(agentSessionId)?.phase === "turn_active", {
      label: "first rapid follow-up was not dispatched",
    });

    expect(harness.getRun(agentSessionId)?.failureMessage).toBeNull();
    const sentFollowups = harness.conductor.requests.filter(
      (request) =>
        request.method === "POST" &&
        request.path.endsWith("/messages") &&
        request.body?.message !== undefined,
    );
    expect(sentFollowups.at(-1)?.body?.message).toBe("first rapid follow-up");
    expect(
      harness.app.ctx.repos.turns.getPendingTurn(
        harness.identity.organizationId,
        agentSessionId,
      )?.body,
    ).toBe("second rapid follow-up");
  });

  test("a prompt queues while the prior sent turn is still creating its message", async () => {
    const createMessageGate = createControllableGate();
    createMessageGate.release();
    const { agentSessionId, harness } = await startCompletedRun({
      createMessageGate,
    });
    createMessageGate.reset();

    const firstActivityId = randomUUID();
    const first = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: firstActivityId,
        body: "first follow-up in create window",
      }),
    );
    expect(await first.json()).toMatchObject({ outcome: "prompted-owner-accepted" });
    await waitUntil(() => createMessageGate.waiterCount() === 1, {
      label: "first createMessage did not park",
    });
    expect(harness.getRun(agentSessionId)?.phase).toBe("turn_active");
    expect(
      harness.app.ctx.repos.turns.getActiveTurn(
        harness.identity.organizationId,
        agentSessionId,
      )?.body,
    ).toBe("first follow-up in create window");

    const second = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: randomUUID(),
        body: "second follow-up must queue",
      }),
    );
    expect(await second.json()).toMatchObject({ outcome: "prompted-owner-queued" });
    await Bun.sleep(20);
    expect(createMessageGate.waiterCount()).toBe(1);
    expect(
      harness.app.ctx.repos.turns.getPendingTurn(
        harness.identity.organizationId,
        agentSessionId,
      )?.body,
    ).toBe("second follow-up must queue");

    const duplicate = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: firstActivityId,
        body: "first follow-up in create window",
      }),
    );
    expect(await duplicate.json()).toMatchObject({
      outcome: "duplicate:prompted-owner-accepted",
    });
    await Bun.sleep(20);
    expect(createMessageGate.waiterCount()).toBe(1);

    createMessageGate.release();
    await waitUntil(() => harness.getRun(agentSessionId)?.phase === "turn_active", {
      label: "first createMessage did not complete",
    });
  });
});
