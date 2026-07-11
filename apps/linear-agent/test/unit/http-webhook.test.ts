import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { handleLinearWebhook } from "../../src/http/webhooks.ts";
import { OWNER_BOUND_REJECTION_BODY } from "../../src/runs/types.ts";
import { MAX_WEBHOOK_BODY_BYTES } from "../../src/webhooks/verify.ts";
import {
  buildCtx,
  closeTestDatabases,
  testDb,
  webhookRequest,
} from "./webhook-test-context.ts";

afterEach(closeTestDatabases);

describe("handleLinearWebhook", () => {
  test("stops reading an oversized request once the body limit is crossed", async () => {
    const totalBytes = MAX_WEBHOOK_BODY_BYTES + 64 * 1024;
    const chunkBytes = 4 * 1024;
    let emittedBytes = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emittedBytes === totalBytes) {
          controller.close();
          return;
        }
        const size = Math.min(chunkBytes, totalBytes - emittedBytes);
        emittedBytes += size;
        controller.enqueue(new Uint8Array(size));
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request("http://localhost/webhooks/linear", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });

    const response = await handleLinearWebhook(buildCtx(testDb()), request);

    expect(response.status).toBe(413);
    expect(emittedBytes).toBeLessThanOrEqual(MAX_WEBHOOK_BODY_BYTES + chunkBytes);
    expect(cancelled).toBe(true);
  });

  test("rejects an invalid signature with 401", async () => {
    const ctx = buildCtx(testDb());
    const body = {
      action: "created",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookTimestamp: Date.now(),
      agentSession: { id: "sess-1", creatorId: "user-owner" },
      promptContext: "hello",
    };
    const response = await handleLinearWebhook(
      ctx,
      webhookRequest(body, "ab".repeat(32)),
    );
    expect(response.status).toBe(401);
    const json = (await response.json()) as { ok: boolean };
    expect(json.ok).toBe(false);
  });

  test("records non-AgentSessionEvent and returns 200", async () => {
    const ctx = buildCtx(testDb());
    const body = {
      action: "create",
      type: "Issue",
      organizationId: "org-1",
      webhookTimestamp: Date.now(),
    };
    const response = await handleLinearWebhook(ctx, webhookRequest(body));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { outcome: string };
    expect(json.outcome).toBe("ignored-non-agent-session-event");
  });

  test("signed payload without type is ignored with 200", async () => {
    const ctx = buildCtx(testDb());
    const body = {
      action: "created",
      organizationId: "org-1",
      webhookTimestamp: Date.now(),
      agentSession: { id: "sess-1", creatorId: "user-owner" },
      promptContext: "hello",
    };
    const response = await handleLinearWebhook(ctx, webhookRequest(body));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { outcome: string };
    expect(json.outcome).toBe("ignored-non-agent-session-event");
  });

  test("duplicate prompted delivery returns the original outcome", async () => {
    const db = testDb();
    const ctx = buildCtx(db);
    const now = Date.now();

    await ctx.repos.installations.save(
      {
        organizationId: "org-1",
        organizationName: "Org",
        appUserId: "app-user",
        appUserName: "App",
      },
      {
        accessToken: "access",
        refreshToken: "refresh",
        tokenType: "Bearer",
        scopes: "read,write",
        expiresAt: now + 60_000,
      },
      now,
    );

    ctx.repos.runs.claimRun({
      organizationId: "org-1",
      agentSessionId: "sess-1",
      ownerLinearUserId: "user-owner",
      ownerConductorUserId: "conductor-owner",
      promptContext: "ctx",
      issueIdentifier: "TOM-1",
      now,
    });
    for (const phase of [
      "acknowledged",
      "target_bound",
      "linked",
      "ready",
      "turn_active",
      "complete",
    ] as const) {
      ctx.repos.runs.advanceRunPhase("org-1", "sess-1", phase, now);
    }
    ctx.repos.runs.recordProvisionedTarget(
      "org-1",
      "sess-1",
      "ws-1",
      "cs-1",
      "https://conductor.build/ws-1",
      now,
    );

    const activityId = randomUUID();
    const body = {
      action: "prompted",
      type: "AgentSessionEvent",
      organizationId: "org-1",
      webhookTimestamp: Date.now(),
      agentSession: { id: "sess-1", creatorId: "user-owner" },
      agentActivity: {
        id: activityId,
        userId: "intruder",
        content: { body: "hi from stranger" },
      },
      promptContext: null,
    };

    const first = await handleLinearWebhook(ctx, webhookRequest(body));
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { outcome: string };
    expect(firstJson.outcome).toBe("prompted-rejected-different-user");

    const second = await handleLinearWebhook(ctx, webhookRequest(body));
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { outcome: string };
    expect(secondJson.outcome).toBe("duplicate:prompted-rejected-different-user");

    const pending = ctx.repos.outbox.listPending(Date.now() + 1_000);
    const rejections = pending.filter((item) => item.kind === "rejection");
    expect(rejections.length).toBe(1);
    const payload = JSON.parse(rejections[0]?.payloadJson ?? "{}") as { body?: string };
    expect(payload.body).toBe(OWNER_BOUND_REJECTION_BODY);
  });
});
