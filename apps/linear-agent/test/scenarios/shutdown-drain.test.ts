import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  createControllableGate,
  postWebhook,
  startScenarioHarness,
  waitUntil,
} from "../harness/index.ts";

describe("scenario: shutdown drains in-flight work", () => {
  test("reconciles a dispatching turn that shutdown stopped before its POST", async () => {
    const messagesGate = createControllableGate();
    const harness = await startScenarioHarness({
      persistentDb: true,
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

      await waitUntil(() => messagesGate.waiterCount() === 1, {
        label: "initial turn did not park before reading its transcript baseline",
      });

      const stopPromise = harness.app.stop();
      messagesGate.release();
      await stopPromise;
    } finally {
      messagesGate.release();
    }

    const messagePath = `/v0/sessions/${harness.identity.sessionId}/messages`;
    expect(
      harness.conductor.requests.filter(
        (request) => request.method === "POST" && request.path === messagePath,
      ),
    ).toHaveLength(0);

    harness.conductor.setScript({
      sessionStatuses: [
        {
          workspaceId: harness.identity.workspaceId,
          sessionId: harness.identity.sessionId,
          status: "idle",
          updatedAt: new Date().toISOString(),
          errorMessage: null,
          lastError: null,
        },
      ],
      transcriptSnapshots: [[]],
    });
    await harness.restart();
    await harness.pumpUntil(
      () =>
        harness.getRun(agentSessionId)?.phase === "turn_active" &&
        harness.conductor.requests.filter(
          (request) => request.method === "POST" && request.path === messagePath,
        ).length === 1,
      { label: "dispatching turn was not reconciled and submitted after restart" },
    );
  });

  test("persists a workspace returned while shutdown is draining", async () => {
    const createGate = createControllableGate();
    const harness = await startScenarioHarness({
      persistentDb: true,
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
        label: "workspace create did not enter the controlled in-flight window",
      });

      const stopPromise = harness.app.stop();
      createGate.release();
      await stopPromise;
    } finally {
      createGate.release();
    }

    await harness.restart();
    const recovered = harness.getRun(agentSessionId);
    expect(recovered?.workspaceId).toBe(harness.identity.workspaceId);
    expect(recovered?.phase).not.toBe("ambiguous");
  });

  test("stop() must wait for in-flight provision before closing SQLite", async () => {
    const linksGate = createControllableGate();
    const harness = await startScenarioHarness({
      persistentDb: true,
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
    const closedDbErrors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      const text = args.map(String).join(" ");
      if (/database is closed/i.test(text)) {
        closedDbErrors.push(text);
      }
      originalError(...args);
    };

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
        label: "provision did not park on AgentSession links before shutdown",
      });

      const stopPromise = harness.app.stop();
      // Correct shutdown drains in-flight provision and stays pending while gated.
      // Buggy shutdown returns immediately and closes SQLite under the waiter.
      const raced = await Promise.race([
        stopPromise.then(() => "stopped-early" as const),
        Bun.sleep(150).then(() => "still-draining" as const),
      ]);
      expect(raced).toBe("still-draining");
      expect(linksGate.waiterCount()).toBeGreaterThan(0);

      linksGate.release();
      await stopPromise;

      await waitUntil(() => linksGate.waiterCount() === 0, {
        label: "links gate waiters did not drain after release",
      });
      await Bun.sleep(50);

      expect(closedDbErrors).toEqual([]);
    } finally {
      console.error = originalError;
      if (!linksGate.isReleased()) {
        linksGate.release();
      }
    }
  });
});
