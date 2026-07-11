import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
  waitForActivity,
  waitForRunPhase,
} from "../harness/index.ts";

describe("scenario: transcript shape drift", () => {
  test("a mismatched session status fails immediately without backoff retries", async () => {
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
            workspaceId: "different-workspace",
            sessionId: "sess-scenario-1",
            status: "idle",
            updatedAt: new Date().toISOString(),
            errorMessage: null,
            lastError: null,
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
    await waitForRunPhase(() => harness.getRun(agentSessionId), "turn_active");

    await harness.app.poller.tick();

    expect(harness.getRun(agentSessionId)?.phase).toBe("failed");
    expect(harness.getRun(agentSessionId)?.failureMessage).toContain("different session");
    expect(
      harness.conductor.requests.filter(
        (request) =>
          request.method === "GET" &&
          request.path === `/v0/sessions/${harness.identity.sessionId}/status`,
      ),
    ).toHaveLength(1);
  });

  test("a valid final answer wins over an earlier unrecognized agent item", async () => {
    const finalAnswer = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 2,
      text: "Finished despite an unfamiliar intermediate envelope.",
      id: "final-after-drift",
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
        transcriptSnapshots: [
          [],
          [
            {
              id: "drifted-intermediate",
              sessionId: "sess-scenario-1",
              sessionIndex: 1,
              type: "agent",
              content: { unexpectedShape: true },
              receivedAt: new Date().toISOString(),
            },
            finalAnswer,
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
      label: "valid final answer after drift did not complete the run",
    });

    expect(harness.getRun(agentSessionId)?.failureMessage).toBeNull();
    const response = await waitForActivity(
      harness.linear.activities,
      (activity) => activity.type === "response",
      { pump: () => harness.pump() },
    );
    expect(response.body).toContain(
      "Finished despite an unfamiliar intermediate envelope.",
    );
  });

  test("a later unrecognized agent item invalidates an earlier final answer", async () => {
    const earlierFinal = finalAnswerTranscript({
      sessionId: "sess-scenario-1",
      sessionIndex: 1,
      text: "This answer was superseded by an unfamiliar event.",
      id: "final-before-drift",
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
        transcriptSnapshots: [
          [],
          [
            earlierFinal,
            {
              id: "drift-after-final",
              sessionId: "sess-scenario-1",
              sessionIndex: 2,
              type: "agent",
              content: { unexpectedShape: true },
              receivedAt: new Date().toISOString(),
            },
          ],
        ],
      },
    });

    const agentSessionId = randomUUID();
    await postWebhook(
      harness.baseUrl,
      buildCreatedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        ownerId: harness.identity.ownerLinearUserId,
      }),
    );

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "failed", {
      label: "later transcript drift did not fail the run",
    });

    expect(harness.getRun(agentSessionId)?.failureMessage).toContain(
      "transcript shape is unrecognized",
    );
    expect(
      harness.linear.activities.some(
        (activity) =>
          activity.type === "response" &&
          activity.body.includes("This answer was superseded"),
      ),
    ).toBeFalse();
  });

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

  test("transcript page schema errors fail the active run immediately", async () => {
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
        transcriptPageSnapshots: [
          { data: [], hasMore: false },
          { data: "not-an-array", hasMore: false },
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

    await waitForRunPhase(() => harness.getRun(agentSessionId), "turn_active");
    await harness.app.poller.tick();

    const transcriptReads = harness.conductor.requests.filter(
      (request) =>
        request.method === "GET" &&
        request.path === `/v0/sessions/${harness.identity.sessionId}/messages`,
    );
    expect(transcriptReads).toHaveLength(2);
    const run = harness.getRun(agentSessionId);
    expect(run?.phase).toBe("failed");
    expect(run?.failureMessage).toContain("failed schema validation");
  });
});
