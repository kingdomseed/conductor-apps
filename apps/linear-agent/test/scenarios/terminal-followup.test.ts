import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { deterministicUuid, failRunVisible } from "../../src/runs/writeback.ts";
import {
  buildPromptedWebhook,
  postWebhook,
  startScenarioHarness,
} from "../harness/index.ts";

describe("scenario: terminal run follow-up", () => {
  test("a follow-up keeps a visibly failed session in Linear's error state", async () => {
    const harness = await startScenarioHarness();
    const agentSessionId = randomUUID();
    const now = Date.now();
    harness.app.ctx.repos.runs.claimRun({
      organizationId: harness.identity.organizationId,
      agentSessionId,
      ownerLinearUserId: harness.identity.ownerLinearUserId,
      ownerConductorUserId: harness.identity.ownerConductorUserId,
      promptContext: "test",
      issueIdentifier: "TOM-1",
      now,
    });
    failRunVisible(
      harness.app.ctx,
      harness.identity.organizationId,
      agentSessionId,
      "original failure",
    );
    await harness.flushOutbox();
    expect(harness.linear.activities.map((activity) => activity.type)).toEqual(["error"]);

    const promptActivityId = randomUUID();
    const prompted = await postWebhook(
      harness.baseUrl,
      buildPromptedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        userId: harness.identity.ownerLinearUserId,
        activityId: promptActivityId,
        body: "Can you retry?",
      }),
    );
    expect(await prompted.json()).toMatchObject({
      outcome: "prompted-rejected-run-failed",
    });
    await harness.flushOutbox();

    expect(harness.getRun(agentSessionId)?.phase).toBe("failed");
    expect(harness.linear.activities.map((activity) => activity.type)).toEqual([
      "error",
      "error",
    ]);
    expect(harness.linear.activities.at(-1)?.id).toBe(
      deterministicUuid(
        `terminal-prompt-error\0${harness.identity.organizationId}\0prompted:${promptActivityId}`,
      ),
    );
  });
});
