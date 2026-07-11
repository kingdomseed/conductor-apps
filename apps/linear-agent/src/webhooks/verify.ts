import { createHmac, timingSafeEqual } from "node:crypto";

/** Linear webhook bodies larger than this are rejected before signature work. */
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

/** Accept webhookTimestamp values within ±60 seconds of receipt. */
export const WEBHOOK_TIMESTAMP_TOLERANCE_MS = 60_000;

export type WebhookHeaders = {
  get(name: string): string | null;
};

/**
 * Verify the `linear-signature` header as hex-encoded HMAC-SHA256 over the raw
 * body bytes, using a timing-safe compare.
 */
export function verifyLinearSignature(input: {
  rawBody: Uint8Array;
  signatureHeader: string | null;
  secret: string;
}): boolean {
  const signature = input.signatureHeader;
  if (signature === null || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false;
  }

  const received = Buffer.from(signature, "hex");
  const expected = createHmac("sha256", input.secret).update(input.rawBody).digest();
  return (
    received.byteLength === expected.byteLength && timingSafeEqual(received, expected)
  );
}

export function isWebhookTimestampFresh(input: {
  webhookTimestamp: number;
  receivedAt: number;
  toleranceMs?: number;
}): boolean {
  const tolerance = input.toleranceMs ?? WEBHOOK_TIMESTAMP_TOLERANCE_MS;
  return Math.abs(input.receivedAt - input.webhookTimestamp) <= tolerance;
}

export function isWebhookBodyWithinLimit(
  rawBody: Uint8Array,
  maxBytes: number = MAX_WEBHOOK_BODY_BYTES,
): boolean {
  return rawBody.byteLength <= maxBytes;
}

/**
 * Combined ingress guards used by the webhook handler before JSON parse work
 * beyond size/signature/freshness checks.
 */
export function verifyWebhookDelivery(input: {
  rawBody: Uint8Array;
  headers: WebhookHeaders;
  secret: string;
  webhookTimestamp: number | null;
  receivedAt: number;
}): {
  withinSizeLimit: boolean;
  signatureValid: boolean;
  timestampFresh: boolean;
} {
  const withinSizeLimit = isWebhookBodyWithinLimit(input.rawBody);
  const signatureValid =
    withinSizeLimit &&
    verifyLinearSignature({
      rawBody: input.rawBody,
      signatureHeader: input.headers.get("linear-signature"),
      secret: input.secret,
    });
  const timestampFresh =
    input.webhookTimestamp !== null &&
    isWebhookTimestampFresh({
      webhookTimestamp: input.webhookTimestamp,
      receivedAt: input.receivedAt,
    });

  return { withinSizeLimit, signatureValid, timestampFresh };
}
