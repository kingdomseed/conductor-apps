import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  buildCreatedWebhook,
  countActivities,
  finalAnswerTranscript,
  postWebhook,
  startScenarioHarness,
  waitForActivity,
} from "../harness/index.ts";

describe("scenario: happy path", () => {
  test("created → thought → workspace → link → prompt → response → complete", async () => {
    const publicBaseUrl = "https://agent.example.com";
    const tomeKeeperProjectId = randomUUID();
    const harness = await startScenarioHarness({
      identity: { projectId: tomeKeeperProjectId },
      extras: { PUBLIC_BASE_URL: publicBaseUrl },
      script: {
        createDelayMs: 5,
        conductorProjects: [
          {
            id: "mythic-project",
            name: "MythicGME2e",
            gitRemote: "https://github.com/jason-holt-digital/mythicgme2e",
          },
          {
            id: tomeKeeperProjectId,
            name: "tome_keeper",
            gitRemote: "https://github.com/jason-holt-digital/tome_keeper",
          },
        ],
        repositorySuggestions: [
          {
            hostname: "github.com",
            repositoryFullName: "jason-holt-digital/tome_keeper",
            confidence: 0.98,
          },
        ],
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
              text: "Smoke understood; no changes made.",
            }),
          ],
        ],
      },
    });

    const agentSessionId = randomUUID();
    const startedAt = Date.now();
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

    await harness.pumpUntil(() => harness.getRun(agentSessionId)?.phase === "complete", {
      label: "happy path did not complete",
    });
    await harness.flushOutbox();

    const run = harness.getRun(agentSessionId);
    expect(run?.phase).toBe("complete");
    expect(run?.workspaceId).toBe(harness.identity.workspaceId);
    expect(run?.conductorSessionId).toBe(harness.identity.sessionId);
    expect(run?.conductorDeepLink).toBe(harness.identity.deepLink);
    expect(run?.issueId).toBe("issue-tom-65");
    expect(run?.issueIdentifier).toBe("TOM-65");
    expect(run?.createCalls).toBe(1);

    const thought = await waitForActivity(
      harness.linear.activities,
      (activity) => activity.type === "thought",
      { pump: () => harness.pump() },
    );
    expect(thought.receivedAt - startedAt).toBeLessThan(10_000);
    expect(countActivities(harness.linear.activities, "thought")).toBe(1);

    expect(harness.linear.externalLinks.length).toBe(1);
    const link = harness.linear.externalLinks[0];
    expect(link?.label).toBe("Open in Conductor");
    expect(link?.url).toStartWith(`${publicBaseUrl}/open?`);

    const create = harness.conductor.requests.find(
      (request) => request.method === "POST" && request.path === "/v0/workspaces",
    );
    expect(create?.body).toMatchObject({
      projectId: harness.identity.projectId,
    });
    expect(create?.body).not.toHaveProperty("name");

    const prompt = harness.conductor.requests.find(
      (request) => request.method === "POST" && request.path.endsWith("/messages"),
    );
    expect(typeof prompt?.body?.message).toBe("string");
    expect(String(prompt?.body?.message)).toContain("Work the task described below.");

    const responseActivity = await waitForActivity(
      harness.linear.activities,
      (activity) =>
        activity.type === "response" &&
        activity.body.includes("Smoke understood; no changes made."),
      { pump: () => harness.pump() },
    );
    expect(responseActivity.body).toContain(String(link?.url));
    expect(responseActivity.body).not.toContain(harness.identity.deepLink);

    const proxiedOpenUrl = String(link?.url).replace(publicBaseUrl, harness.baseUrl);
    const open = await fetch(proxiedOpenUrl, { redirect: "manual" });
    expect(open.status).toBe(307);
    expect(open.headers.get("location")).toBe(harness.identity.deepLink);
  });
});
