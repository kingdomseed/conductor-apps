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
    const secondBody: unknown = await second.json();
    expect(secondBody).toEqual(
      expect.objectContaining({
        outcome: expect.stringMatching(/^duplicate:/),
      }),
    );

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

  test("duplicate created while provisioning → one workspace, run still completes", async () => {
    const harness = await startScenarioHarness({
      script: {
        // Hold workspace initializing so the first create stays mid-provision.
        readyAfterStatusReads: 1_000,
        workspaceStatuses: [
          {
            workspaceId: "ws-scenario-1",
            status: "initializing",
            lifecycleStep: "preparing",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
          },
        ],
        transcriptSnapshots: [[]],
      },
    });

    const agentSessionId = randomUUID();
    const first = await postWebhook(
      harness.baseUrl,
      buildCreatedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        ownerId: harness.identity.ownerLinearUserId,
        deliveryId: "delivery-provisioning-1",
      }),
    );
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ outcome: "created-accepted" });

    await harness.pumpUntil(
      () => {
        const run = harness.getRun(agentSessionId);
        return (
          run !== null &&
          run.workspaceId !== null &&
          run.phase !== "complete" &&
          run.phase !== "failed" &&
          run.phase !== "ambiguous"
        );
      },
      { label: "run did not enter provisioning before duplicate" },
    );

    expect(harness.getRun(agentSessionId)?.phase).not.toBe("complete");

    const createsWhileProvisioning = harness.conductor.requests.filter(
      (request) => request.method === "POST" && request.path === "/v0/workspaces",
    );
    expect(createsWhileProvisioning).toHaveLength(1);

    const duplicate = await postWebhook(
      harness.baseUrl,
      buildCreatedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        ownerId: harness.identity.ownerLinearUserId,
        deliveryId: "delivery-provisioning-2",
      }),
    );
    expect(duplicate.status).toBe(200);
    const duplicateBody: unknown = await duplicate.json();
    expect(duplicateBody).toEqual(
      expect.objectContaining({
        outcome: expect.stringMatching(/^duplicate:/),
      }),
    );

    harness.conductor.setScript({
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
            text: "Done after mid-provision duplicate.",
          }),
        ],
      ],
    });

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "run did not complete after mid-provision duplicate",
    });

    const creates = harness.conductor.requests.filter(
      (request) => request.method === "POST" && request.path === "/v0/workspaces",
    );
    expect(creates).toHaveLength(1);
    expect(harness.getRun(agentSessionId)?.createCalls).toBe(1);
    expect(harness.getRun(agentSessionId)?.phase).toBe("complete");
  });
});
