import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import {
  isWebhookBodyWithinLimit,
  isWebhookTimestampFresh,
  MAX_WEBHOOK_BODY_BYTES,
  verifyLinearSignature,
  verifyWebhookDelivery,
} from "../../src/webhooks/verify.ts";

const SECRET = "webhook-signing-secret-for-unit-tests-32b";

function sign(rawBody: Uint8Array): string {
  return createHmac("sha256", SECRET).update(rawBody).digest("hex");
}

describe("webhook verify", () => {
  test("accepts a valid signature and fresh timestamp", () => {
    const rawBody = new TextEncoder().encode('{"ok":true}');
    const receivedAt = 1_720_000_000_000;
    const signature = sign(rawBody);

    expect(
      verifyLinearSignature({
        rawBody,
        signatureHeader: signature,
        secret: SECRET,
      }),
    ).toBe(true);

    expect(
      isWebhookTimestampFresh({
        webhookTimestamp: receivedAt - 1_000,
        receivedAt,
      }),
    ).toBe(true);

    const headers = new Headers({ "linear-signature": signature });
    const result = verifyWebhookDelivery({
      rawBody,
      headers,
      secret: SECRET,
      webhookTimestamp: receivedAt,
      receivedAt,
    });
    expect(result).toEqual({
      withinSizeLimit: true,
      signatureValid: true,
      timestampFresh: true,
    });
  });

  test("rejects a bad signature", () => {
    const rawBody = new TextEncoder().encode('{"ok":true}');
    expect(
      verifyLinearSignature({
        rawBody,
        signatureHeader: "ab".repeat(32),
        secret: SECRET,
      }),
    ).toBe(false);
  });

  test("rejects a stale timestamp outside ±60s", () => {
    const receivedAt = 1_720_000_000_000;
    expect(
      isWebhookTimestampFresh({
        webhookTimestamp: receivedAt - 61_000,
        receivedAt,
      }),
    ).toBe(false);
    expect(
      isWebhookTimestampFresh({
        webhookTimestamp: receivedAt + 61_000,
        receivedAt,
      }),
    ).toBe(false);
  });

  test("rejects oversized bodies", () => {
    const rawBody = new Uint8Array(MAX_WEBHOOK_BODY_BYTES + 1);
    expect(isWebhookBodyWithinLimit(rawBody)).toBe(false);
  });
});
