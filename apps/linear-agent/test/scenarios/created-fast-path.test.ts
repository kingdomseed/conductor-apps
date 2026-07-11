import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { buildRoutingUrl } from "../../src/routing/marker.ts";
import { OPEN_IN_CONDUCTOR_LABEL } from "../../src/runs/types.ts";
import {
  buildCreatedWebhook,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
  TEST_SECRETS,
  waitForActivity,
} from "../harness/index.ts";

describe("scenario: created webhook fast path (F1)", () => {
  test("acks created before any Agent Session GraphQL readback", async () => {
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
              text: "Fast-path ok.",
            }),
          ],
        ],
      },
    });

    const agentSessionId = randomUUID();
    const readsBefore = harness.linear.graphqlRequests.filter((request) => {
      const query = request.query;
      return (
        typeof query === "string" && query.includes("query ConductorAppsAgentSession")
      );
    }).length;

    const response = await postWebhook(
      harness.baseUrl,
      buildCreatedWebhook({
        organizationId: harness.identity.organizationId,
        agentSessionId,
        ownerId: harness.identity.ownerLinearUserId,
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "created-accepted" });

    // Synchronous path must not have awaited a session readback.
    const readsAtAck = harness.linear.graphqlRequests.filter((request) => {
      const query = request.query;
      return (
        typeof query === "string" && query.includes("query ConductorAppsAgentSession")
      );
    }).length;
    expect(readsAtAck).toBe(readsBefore);

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "background provision did not complete after fast ack",
    });

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" && activity.body.includes("Fast-path ok."),
      { pump: () => harness.pump() },
    );
  });
});

describe("scenario: active session marker recovery (F2)", () => {
  test("created redelivery with status active recovers via signed marker", async () => {
    const agentSessionId = randomUUID();
    const harness = await startScenarioHarness({
      script: {
        currentAgentSession: { status: "active" },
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
              text: "Recovered from active.",
            }),
          ],
        ],
      },
    });

    const markerUrl = buildRoutingUrl({
      publicBaseUrl: harness.baseUrl,
      signingSecret: TEST_SECRETS.routingMarkerSigningSecret,
      payload: {
        version: 1,
        organizationId: harness.identity.organizationId,
        agentSessionId,
        workspaceId: harness.identity.workspaceId,
        sessionId: harness.identity.sessionId,
        ownerLinearUserId: harness.identity.ownerLinearUserId,
        ownerConductorUserId: harness.app.ctx.conductorOwnerUserId,
      },
    });
    harness.linear.setScript({
      currentAgentSession: { status: "active" },
      externalLinks: [{ label: OPEN_IN_CONDUCTOR_LABEL, url: markerUrl }],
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
            text: "Recovered from active.",
          }),
        ],
      ],
    });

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
      label: "active+marker recovery did not complete",
    });

    // Must reuse the recovered workspace — no fresh create.
    const creates = harness.conductor.requests.filter(
      (request) => request.method === "POST" && request.path === "/v0/workspaces",
    );
    expect(creates).toHaveLength(0);
    expect(harness.getRun(agentSessionId)?.workspaceId).toBe(
      harness.identity.workspaceId,
    );

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" && activity.body.includes("Recovered from active."),
      { pump: () => harness.pump() },
    );
  });
});
