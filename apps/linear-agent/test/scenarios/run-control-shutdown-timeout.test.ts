import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { drainInflightProvisions } from "../../src/runs/provision.ts";
import {
  buildCreatedWebhook,
  buildPromptedWebhook,
  createControllableGate,
  postWebhook,
  startScenarioHarness,
  waitUntil,
} from "../harness/index.ts";

describe("scenario: bounded shutdown ignores late run-control work", () => {
  test("a cancellation failure after the bounded drain does not write to closed SQLite", async () => {
    const cancelGate = createControllableGate();
    const harness = await startScenarioHarness({
      shutdownDrainMs: 20,
      script: {
        cancelSessionGate: cancelGate,
        cancelSessionHttpStatuses: [500],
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
        transcriptSnapshots: [[]],
      },
    });
    const agentSessionId = randomUUID();
    const closedDbErrors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      const message = args.map(String).join(" ");
      if (/closed database|database is closed/i.test(message)) {
        closedDbErrors.push(message);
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
      await harness.pumpUntil(
        () => harness.getRun(agentSessionId)?.phase === "turn_active",
        { label: "run did not become active before shutdown Stop" },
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

      const controlTick = harness.app.controlWorker.tick();
      await waitUntil(() => cancelGate.waiterCount() === 1, {
        label: "cancellation did not enter the controlled in-flight window",
      });

      await harness.app.stop();
      cancelGate.release();
      await controlTick;

      expect(closedDbErrors).toEqual([]);
    } finally {
      console.error = originalError;
      cancelGate.release();
    }
  });

  test("a late session status after the bounded drain does not write to closed SQLite", async () => {
    const statusGate = createControllableGate();
    statusGate.release();
    const harness = await startScenarioHarness({
      shutdownDrainMs: 20,
      script: {
        getSessionStatusGate: statusGate,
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
        transcriptSnapshots: [[]],
      },
    });
    const agentSessionId = randomUUID();
    const closedDbErrors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      const message = args.map(String).join(" ");
      if (/closed database|database is closed/i.test(message)) {
        closedDbErrors.push(message);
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
      await harness.pumpUntil(
        () => harness.getRun(agentSessionId)?.phase === "turn_active",
        { label: "run did not become active before the late status read" },
      );

      harness.conductor.setScript({
        getSessionStatusGate: statusGate,
        sessionStatuses: [
          {
            workspaceId: harness.identity.workspaceId,
            sessionId: harness.identity.sessionId,
            status: "error",
            updatedAt: new Date().toISOString(),
            errorMessage: "late session failure",
            lastError: null,
          },
        ],
      });
      statusGate.reset();
      await Bun.sleep(10);
      harness.app.poller.start();
      await waitUntil(() => statusGate.waiterCount() === 1, {
        label: "session status read did not enter the controlled in-flight window",
      });

      await harness.app.stop();
      statusGate.release();
      await harness.app.poller.drain();

      expect(closedDbErrors).toEqual([]);
    } finally {
      console.error = originalError;
      statusGate.release();
    }
  });

  test("a late idle transcript after the bounded drain does not write to closed SQLite", async () => {
    const transcriptGate = createControllableGate();
    transcriptGate.release();
    const harness = await startScenarioHarness({
      shutdownDrainMs: 20,
      script: {
        listSessionMessagesGate: transcriptGate,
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
        transcriptSnapshots: [[]],
      },
    });
    const agentSessionId = randomUUID();
    const db = harness.app.ctx.db;
    const closeDb = db.close.bind(db);
    let closeRequests = 0;
    db.close = () => {
      closeRequests += 1;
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
      await harness.pumpUntil(
        () => harness.getRun(agentSessionId)?.phase === "turn_active",
        { label: "run did not become active before the late transcript read" },
      );
      expect(
        harness.app.ctx.repos.turns.getActiveTurn(
          harness.identity.organizationId,
          agentSessionId,
        )?.baselineSessionIndex,
      ).toBe(-1);

      harness.conductor.setScript({
        listSessionMessagesGate: transcriptGate,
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
        transcript: [
          {
            id: "late-final",
            sessionId: harness.identity.sessionId,
            sessionIndex: 1,
            type: "agent",
            content: {
              rawPayload: {
                event: {
                  item: {
                    type: "agentMessage",
                    phase: "final_answer",
                    text: "Late final answer.",
                  },
                },
              },
            },
            receivedAt: new Date().toISOString(),
          },
        ],
      });
      transcriptGate.reset();
      await Bun.sleep(10);
      harness.app.poller.start();
      await waitUntil(() => transcriptGate.waiterCount() === 1, {
        label: "transcript read did not enter the controlled in-flight window",
      });

      await harness.app.stop();
      expect(closeRequests).toBe(1);
      transcriptGate.release();
      await harness.app.poller.drain();

      expect(harness.getRun(agentSessionId)?.phase).toBe("turn_active");
    } finally {
      transcriptGate.release();
      closeDb();
    }
  });

  test("a workspace create result after the bounded drain does not write closed SQLite", async () => {
    const createGate = createControllableGate();
    const harness = await startScenarioHarness({
      persistentDb: true,
      shutdownDrainMs: 20,
      script: { createWorkspaceGate: createGate },
    });
    const agentSessionId = randomUUID();
    const closedDbErrors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      const message = args.map(String).join(" ");
      if (/closed database|database is closed/i.test(message)) {
        closedDbErrors.push(message);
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
      await waitUntil(() => createGate.waiterCount() === 1, {
        label: "workspace create did not enter the late-result window",
      });

      const lateProvision = drainInflightProvisions(harness.app.ctx);
      await harness.app.stop();
      expect(createGate.waiterCount()).toBe(1);
      createGate.release();
      await lateProvision;

      expect(closedDbErrors).toEqual([]);
      await harness.restart();
      expect(harness.getRun(agentSessionId)?.workspaceId).toBeNull();
      expect(harness.getRun(agentSessionId)?.phase).toBe("ambiguous");
    } finally {
      console.error = originalError;
      createGate.release();
    }
  });
});
