import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
  waitForActivity,
} from "../harness/index.ts";

describe("scenario: restart recovery", () => {
  test("reboot after target bound resumes and completes the run", async () => {
    const harness = await startScenarioHarness({
      persistentDb: true,
      script: {
        // Hold in initializing so we can stop after target_bound/linked.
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
      () => {
        const run = harness.getRun(agentSessionId);
        return (
          run !== null &&
          run.workspaceId !== null &&
          (run.phase === "target_bound" ||
            run.phase === "linked" ||
            run.phase === "ready" ||
            run.phase === "turn_active")
        );
      },
      { label: "run did not bind a workspace before restart" },
    );

    const before = harness.getRun(agentSessionId);
    expect(before?.workspaceId).toBe(harness.identity.workspaceId);
    expect(before?.phase).not.toBe("complete");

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
            text: "Recovered after restart.",
          }),
        ],
      ],
    });

    await harness.restart();

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "restart recovery did not complete",
    });

    expect(harness.getRun(agentSessionId)?.createCalls).toBe(1);
    const creates = harness.conductor.requests.filter(
      (request) => request.method === "POST" && request.path === "/v0/workspaces",
    );
    expect(creates).toHaveLength(1);

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("Recovered after restart."),
      { pump: () => harness.pump() },
    );
  });
});
