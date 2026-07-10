import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { MAX_WEBHOOK_BODY_BYTES } from "../../src/webhooks/verify.ts";
import {
  buildCreatedWebhook,
  postRawWebhook,
  postWebhook,
  signWebhookBody,
  startScenarioHarness,
} from "../harness/index.ts";

describe("scenario: webhook ingress rejects", () => {
  test("bad signature / stale timestamp / oversized body create no state", async () => {
    const harness = await startScenarioHarness();
    const agentSessionId = randomUUID();
    const staleAgentSessionId = randomUUID();

    const valid = buildCreatedWebhook({
      organizationId: harness.identity.organizationId,
      agentSessionId,
      ownerId: harness.identity.ownerLinearUserId,
    });

    const badSig = await postRawWebhook(harness.baseUrl, {
      rawBody: valid.rawBody,
      headers: { "linear-signature": "0".repeat(64) },
    });
    expect(badSig.status).toBe(401);
    expect(harness.getRun(agentSessionId)).toBeNull();

    const stale = buildCreatedWebhook({
      organizationId: harness.identity.organizationId,
      agentSessionId: staleAgentSessionId,
      ownerId: harness.identity.ownerLinearUserId,
      webhookTimestamp: Date.now() - 120_000,
    });
    const staleResponse = await postWebhook(harness.baseUrl, stale);
    expect(staleResponse.status).toBe(401);
    expect(harness.getRun(staleAgentSessionId)).toBeNull();

    const oversized = new Uint8Array(MAX_WEBHOOK_BODY_BYTES + 1);
    oversized.fill(0x61);
    const oversizedResponse = await postRawWebhook(harness.baseUrl, {
      rawBody: oversized,
      headers: {
        "linear-signature": signWebhookBody(Buffer.from(oversized).toString("utf8")),
      },
    });
    expect(oversizedResponse.status).toBe(413);
    expect(harness.getRun(agentSessionId)).toBeNull();
    expect(harness.getRun(staleAgentSessionId)).toBeNull();

    expect(
      harness.conductor.requests.filter((request) => request.path !== "/me"),
    ).toHaveLength(0);
  });
});
