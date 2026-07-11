import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  createControllableGate,
  postWebhook,
  startScenarioHarness,
  waitUntil,
} from "../harness/index.ts";

describe("scenario: shutdown drains in-flight work (finding 3)", () => {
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
