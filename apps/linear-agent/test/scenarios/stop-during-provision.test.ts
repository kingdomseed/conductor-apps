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

function workspaceCreateCount(requests: Array<{ method: string; path: string }>): number {
  return requests.filter((r) => r.method === "POST" && r.path === "/v0/workspaces")
    .length;
}

describe("scenario: stop during stale provision", () => {
  test("owner stop during recoverTargetFromLinear must not create a workspace", async () => {
    const linksGate = createControllableGate();
    const harness = await startScenarioHarness({
      script: {
        agentSessionLinksGate: linksGate,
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

      await waitUntil(() => linksGate.waiterCount() > 0, {
        label: "provision did not park on AgentSession links recovery",
      });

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
      expect(stop.status).toBe(200);
      expect(await stop.json()).toMatchObject({ outcome: "prompted-stop-accepted" });

      await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "failed", {
        label: "owner stop did not fail the run while provision was parked",
      });
      expect(harness.getRun(agentSessionId)?.failureMessage).toBe("Stopped by owner.");
    } finally {
      linksGate.release();
    }

    // Let the stale provisioner resume and (buggily) attempt createWorkspace.
    await waitUntil(() => linksGate.waiterCount() === 0, {
      label: "links gate waiters did not drain after release",
    });
    await Bun.sleep(50);
    await harness.pump();

    expect(workspaceCreateCount(harness.conductor.requests)).toBe(0);
    expect(harness.getRun(agentSessionId)?.phase).toBe("failed");
    expect(harness.getRun(agentSessionId)?.workspaceId).toBeNull();
  });

  test("stop persists cancellation until an in-flight create returns its session", async () => {
    const createGate = createControllableGate();
    const harness = await startScenarioHarness({
      script: { createWorkspaceGate: createGate },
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
      await waitUntil(() => createGate.waiterCount() === 1, {
        label: "workspace create did not enter the in-flight window",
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
              body: "stop",
            }),
          )
        ).status,
      ).toBe(200);
      await harness.pump();
      expect(harness.getRun(agentSessionId)?.cancellationRequestedAt).not.toBeNull();
      expect(harness.getRun(agentSessionId)?.cancellationCompletedAt).toBeNull();
    } finally {
      createGate.release();
    }

    await waitUntil(() => harness.getRun(agentSessionId)?.conductorSessionId !== null, {
      label: "returned workspace session was not persisted after Stop",
    });
    await Bun.sleep(55);
    await harness.pumpUntil(
      () => harness.getRun(agentSessionId)?.cancellationCompletedAt !== null,
      { label: "bound session was not canceled after Stop" },
    );
    expect(
      harness.conductor.requests.filter(
        (request) =>
          request.method === "POST" &&
          request.path === `/v0/sessions/${harness.identity.sessionId}/cancel`,
      ),
    ).toHaveLength(1);
  });

  test("restart completes Stop after workspace creation settles without a target", async () => {
    const createGate = createControllableGate();
    const harness = await startScenarioHarness({
      persistentDb: true,
      script: {
        createWorkspaceGate: createGate,
        createWorkspaceHttpStatus: 500,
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
      await waitUntil(() => createGate.waiterCount() === 1, {
        label: "rejected workspace create did not enter the in-flight window",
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
              body: "stop",
            }),
          )
        ).status,
      ).toBe(200);
    } finally {
      createGate.release();
    }

    await waitUntil(() => createGate.waiterCount() === 0, {
      label: "rejected workspace create did not settle",
    });
    await Bun.sleep(25);
    await harness.restart();
    await Bun.sleep(55);
    await harness.pump();
    await harness.pump();

    expect(harness.getRun(agentSessionId)?.workspaceId).toBeNull();
    expect(harness.getRun(agentSessionId)?.cancellationCompletedAt).not.toBeNull();
    expect(
      harness.linear.activities.filter(
        (activity) =>
          activity.type === "response" &&
          activity.body.includes("will not send further work"),
      ),
    ).toHaveLength(1);
    expect(
      harness.conductor.requests.filter((request) => request.path.endsWith("/cancel")),
    ).toHaveLength(0);
  });
});
