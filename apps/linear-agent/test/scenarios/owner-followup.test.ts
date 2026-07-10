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

describe("scenario: owner follow-up", () => {
  test("owner prompted while idle → message forwarded and response written back", async () => {
    const initial = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 1,
      text: "Initial complete.",
      id: "initial-final",
    });
    const followup = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 3,
      text: "Owner follow-up complete.",
      id: "followup-final",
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
        transcriptSnapshots: [[], [initial], [initial], [initial, followup]],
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

    const messagesBefore = harness.conductor.messageCount();
    const activityId = randomUUID();
    const prompted = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId,
        body: "Owner follow-up from current schema.",
      }),
    );
    expect(await prompted.json()).toMatchObject({
      outcome: "prompted-owner-accepted",
    });

    await harness.pumpUntil(
      () =>
        harness.conductor.messageCount() > messagesBefore &&
        harness.getRun(agentSessionId)?.phase === "complete",
      { label: "owner follow-up did not complete" },
    );

    const followupMessage = harness.conductor.requests.find(
      (request) =>
        request.method === "POST" &&
        request.path.endsWith("/messages") &&
        request.body?.message === "Owner follow-up from current schema.",
    );
    expect(followupMessage).toBeDefined();

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("Owner follow-up complete."),
      { pump: () => harness.pump() },
    );
  });
});
