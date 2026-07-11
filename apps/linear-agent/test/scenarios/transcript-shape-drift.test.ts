import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  postWebhook,
  startScenarioHarness,
  waitForActivity,
} from "../harness/index.ts";

describe("scenario: transcript shape drift", () => {
  test("unrecognized transcript fails loud without hanging", async () => {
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
        // Empty baseline, then a structured-but-unrecognized agent envelope.
        transcriptSnapshots: [
          [],
          [
            {
              id: "drifted",
              sessionId: "sess-scenario-1",
              sessionIndex: 1,
              type: "agent",
              content: {
                unexpectedShape: true,
                rawPayload: { broken: true },
              },
              receivedAt: new Date().toISOString(),
            },
          ],
        ],
      },
      extras: {
        CONDUCTOR_SESSION_TIMEOUT_MS: "30000",
      },
    });

    const agentSessionId = randomUUID();
    const startedAt = Date.now();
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

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "failed", {
      attempts: 200,
      label: "shape drift did not fail the run",
    });

    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(harness.getRun(agentSessionId)?.failureMessage ?? "").toContain(
      "transcript shape is unrecognized",
    );

    const error = await waitForActivity(
      harness.linear.activities,
      (activity) => activity.type === "error",
      { pump: () => harness.pump() },
    );
    expect(error.body).toContain("The Conductor run failed.");
  });
});
