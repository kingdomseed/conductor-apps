import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  countActivities,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
} from "../harness/index.ts";

describe("scenario: duplicate created delivery", () => {
  test("duplicate created → exactly one workspace and one acknowledgment", async () => {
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
              text: "Done once.",
            }),
          ],
        ],
      },
    });

    const agentSessionId = randomUUID();
    const signed = buildCreatedWebhook({
      organizationId: harness.identity.organizationId,
      agentSessionId,
      ownerId: harness.identity.ownerLinearUserId,
      deliveryId: "delivery-1",
    });

    const first = await postWebhook(harness.baseUrl, signed);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ outcome: "created-accepted" });

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "first created delivery did not complete",
    });

    const createsAfterFirst = harness.conductor.requests.filter(
      (request) => request.method === "POST" && request.path === "/v0/workspaces",
    ).length;
    const thoughtsAfterFirst = countActivities(harness.linear.activities, "thought");

    const duplicate = buildCreatedWebhook({
      organizationId: harness.identity.organizationId,
      agentSessionId,
      ownerId: harness.identity.ownerLinearUserId,
      deliveryId: "delivery-2",
    });
    const second = await postWebhook(harness.baseUrl, duplicate);
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { outcome: string };
    expect(secondJson.outcome).toStartWith("duplicate:");

    await harness.pump();
    await Bun.sleep(20);
    await harness.pump();

    const creates = harness.conductor.requests.filter(
      (request) => request.method === "POST" && request.path === "/v0/workspaces",
    );
    expect(creates).toHaveLength(createsAfterFirst);
    expect(creates).toHaveLength(1);
    expect(countActivities(harness.linear.activities, "thought")).toBe(
      thoughtsAfterFirst,
    );
    expect(thoughtsAfterFirst).toBe(1);
    expect(harness.getRun(agentSessionId)?.createCalls).toBe(1);
    expect(harness.getRun(agentSessionId)?.phase).toBe("complete");
  });
});
