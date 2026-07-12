import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { OWNER_BOUND_REJECTION_BODY } from "../../src/runs/types.ts";
import {
  buildCreatedWebhook,
  buildPromptedWebhook,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
  waitForActivity,
} from "../harness/index.ts";

describe("scenario: cross-user rejection", () => {
  test("different user is rejected; duplicate delivery does not spam", async () => {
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
              text: "Initial complete.",
            }),
          ],
        ],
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
      label: "setup turn did not complete",
    });

    const messagesBefore = harness.conductor.messageCount();
    const intruderId = randomUUID();
    const activityId = randomUUID();
    const signed = buildPromptedWebhook({
      organizationId: harness.identity.organizationId,
      agentSessionId,
      userId: intruderId,
      activityId,
      body: "This must not route.",
    });

    const first = await postWebhook(harness.baseUrl, signed);
    expect(await first.json()).toMatchObject({
      outcome: "prompted-rejected-different-user",
    });

    const duplicate = await postWebhook(harness.baseUrl, signed);
    expect(await duplicate.json()).toMatchObject({
      outcome: "duplicate:prompted-rejected-different-user",
    });

    await harness.pumpUntil(
      () =>
        harness.linear.activities.some(
          (activity) =>
            activity.type === "response" && activity.body.includes("owner-bound"),
        ),
      { label: "rejection activity was not written" },
    );

    const rejection = await waitForActivity(
      harness.linear.activities,
      (activity) => activity.type === "response" && activity.body.includes("owner-bound"),
      { pump: () => harness.pump() },
    );
    expect(rejection.body).toBe(OWNER_BOUND_REJECTION_BODY);

    const rejectionIds = harness.linear.activities
      .filter(
        (activity) =>
          activity.type === "response" && activity.body.includes("owner-bound"),
      )
      .map((activity) => activity.id);
    expect(new Set(rejectionIds).size).toBe(1);
    expect(harness.conductor.messageCount()).toBe(messagesBefore);

    const again = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: intruderId,
        activityId: randomUUID(),
        body: "Still not the owner.",
      }),
    );
    expect(await again.json()).toMatchObject({
      outcome: "prompted-rejected-different-user",
    });
    expect(harness.conductor.messageCount()).toBe(messagesBefore);
  });
});
