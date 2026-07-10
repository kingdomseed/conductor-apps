import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { TOKEN_REFRESH_SKEW_MS } from "../../src/linear/tokens.ts";
import {
  buildCreatedWebhook,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
  waitForActivity,
} from "../harness/index.ts";

describe("scenario: Linear token refresh", () => {
  test("expired token refreshes, persists bundle, and writeback succeeds", async () => {
    const now = Date.now();
    const harness = await startScenarioHarness({
      tokenExpiresAt: now + TOKEN_REFRESH_SKEW_MS - 1_000,
      accessToken: "test-linear-access-token",
      refreshToken: "test-linear-refresh-token",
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
              text: "Refreshed token writeback ok.",
            }),
          ],
        ],
      },
    });

    // GraphQL requires the current token; after refresh the fake switches required token.
    harness.linear.setRequiredAccessToken("test-linear-access-token");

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
      label: "token refresh path did not complete",
    });

    expect(harness.linear.tokenRefreshes.length).toBeGreaterThanOrEqual(1);
    expect(harness.linear.currentAccessToken()).toBe("refreshed-linear-access-token");

    const installation = await harness.app.ctx.repos.installations.get(
      harness.identity.organizationId,
    );
    expect(installation?.accessToken).toBe("refreshed-linear-access-token");
    expect(installation?.refreshToken).toBe("refreshed-linear-refresh-token");

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("Refreshed token writeback ok."),
      { pump: () => harness.pump() },
    );
  });

  test("401 before local expiry force-refreshes once and continues", async () => {
    const now = Date.now();
    const harness = await startScenarioHarness({
      // Far-future expiry: ensureFresh alone must not refresh.
      tokenExpiresAt: now + 60 * 60 * 1_000,
      accessToken: "test-linear-access-token",
      refreshToken: "test-linear-refresh-token",
      script: {
        graphqlUnauthorizedRemaining: 1,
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
              text: "401-retry writeback ok.",
            }),
          ],
        ],
      },
    });

    harness.linear.setRequiredAccessToken("test-linear-access-token");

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
      label: "401 auth-retry path did not complete",
    });

    expect(harness.linear.tokenRefreshes.length).toBeGreaterThanOrEqual(1);
    expect(harness.linear.currentAccessToken()).toBe("refreshed-linear-access-token");

    const installation = await harness.app.ctx.repos.installations.get(
      harness.identity.organizationId,
    );
    expect(installation?.accessToken).toBe("refreshed-linear-access-token");
    expect(installation?.refreshToken).toBe("refreshed-linear-refresh-token");

    await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" && activity.body.includes("401-retry writeback ok."),
      { pump: () => harness.pump() },
    );
  });
});
