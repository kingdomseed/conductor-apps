import { createHash } from "node:crypto";
import { processAgentSessionEvent } from "../runs/index.ts";
import type { AppContext } from "../runs/types.ts";
import { parseAgentSessionEvent } from "../webhooks/parse.ts";
import { MAX_WEBHOOK_BODY_BYTES, verifyWebhookDelivery } from "../webhooks/verify.ts";
import { json } from "./responses.ts";

type RequestBodyResult = { kind: "ok"; rawBody: Uint8Array } | { kind: "too-large" };

async function readRequestBodyWithinLimit(
  request: Request,
  maxBytes: number = MAX_WEBHOOK_BODY_BYTES,
): Promise<RequestBodyResult> {
  if (request.body === null) {
    return { kind: "ok", rawBody: new Uint8Array() };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) {
      break;
    }
    totalBytes += next.value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      return { kind: "too-large" };
    }
    chunks.push(next.value);
  }

  const rawBody = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    rawBody.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "ok", rawBody };
}

function headerGet(headers: Headers): { get(name: string): string | null } {
  return {
    get(name: string): string | null {
      return headers.get(name);
    },
  };
}

/**
 * POST /webhooks/linear — verify, audit, enqueue, respond fast (SPEC §6.1).
 */
export async function handleLinearWebhook(
  ctx: AppContext,
  request: Request,
): Promise<Response> {
  const receivedAt = ctx.now();
  const body = await readRequestBodyWithinLimit(request);
  if (body.kind === "too-large") {
    return json({ ok: false, error: "Webhook body too large." }, 413);
  }
  const rawBody = body.rawBody;

  let bodyJson: unknown = null;
  try {
    bodyJson = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    bodyJson = null;
  }

  const bodyTimestamp =
    typeof bodyJson === "object" &&
    bodyJson !== null &&
    "webhookTimestamp" in bodyJson &&
    typeof bodyJson.webhookTimestamp === "number"
      ? bodyJson.webhookTimestamp
      : null;

  const verification = verifyWebhookDelivery({
    rawBody,
    headers: headerGet(request.headers),
    secret: ctx.config.linearWebhookSigningSecret,
    webhookTimestamp: bodyTimestamp,
    receivedAt,
  });

  const organizationId =
    typeof bodyJson === "object" &&
    bodyJson !== null &&
    "organizationId" in bodyJson &&
    typeof bodyJson.organizationId === "string"
      ? bodyJson.organizationId
      : null;

  const agentSession =
    typeof bodyJson === "object" &&
    bodyJson !== null &&
    "agentSession" in bodyJson &&
    typeof bodyJson.agentSession === "object" &&
    bodyJson.agentSession !== null &&
    "id" in bodyJson.agentSession &&
    typeof bodyJson.agentSession.id === "string"
      ? bodyJson.agentSession.id
      : null;

  const action =
    typeof bodyJson === "object" &&
    bodyJson !== null &&
    "action" in bodyJson &&
    typeof bodyJson.action === "string"
      ? bodyJson.action
      : null;

  const webhookId =
    typeof bodyJson === "object" &&
    bodyJson !== null &&
    "webhookId" in bodyJson &&
    typeof bodyJson.webhookId === "string"
      ? bodyJson.webhookId
      : null;

  const deliveryId = request.headers.get("linear-delivery");
  const rawSha256 = createHash("sha256").update(rawBody).digest("hex");

  const deliveryRecordId = ctx.repos.webhookDeliveries.capture({
    organizationId,
    agentSessionId: agentSession,
    action,
    deliveryId,
    webhookId,
    rawSha256,
    signature: request.headers.get("linear-signature"),
    headerTimestamp: request.headers.get("linear-timestamp"),
    bodyTimestamp,
    receivedAt,
    signatureValid: verification.signatureValid,
    timestampFresh: verification.timestampFresh,
  });

  if (!verification.signatureValid) {
    ctx.repos.webhookDeliveries.finish(
      deliveryRecordId,
      "rejected-invalid-signature",
      401,
    );
    return json({ ok: false, error: "Invalid webhook signature." }, 401);
  }

  if (!verification.timestampFresh) {
    ctx.repos.webhookDeliveries.finish(deliveryRecordId, "rejected-stale-timestamp", 401);
    return json({ ok: false, error: "Stale webhook timestamp." }, 401);
  }

  const eventType =
    typeof bodyJson === "object" &&
    bodyJson !== null &&
    "type" in bodyJson &&
    typeof bodyJson.type === "string"
      ? bodyJson.type
      : null;

  if (eventType !== "AgentSessionEvent") {
    const outcome = "ignored-non-agent-session-event";
    ctx.repos.webhookDeliveries.finish(deliveryRecordId, outcome, 200);
    return json({ ok: true, outcome }, 200);
  }

  const event = parseAgentSessionEvent(bodyJson);
  if (event === null) {
    ctx.repos.webhookDeliveries.finish(deliveryRecordId, "rejected-invalid-payload", 400);
    return json({ ok: false, error: "Invalid AgentSessionEvent payload." }, 400);
  }

  try {
    const result = await processAgentSessionEvent(ctx, event);
    ctx.repos.webhookDeliveries.finish(deliveryRecordId, result.outcome, result.status);
    return json({ ok: result.status === 200, outcome: result.outcome }, result.status);
  } catch (error) {
    console.error("[webhooks/linear]", error);
    ctx.repos.webhookDeliveries.finish(deliveryRecordId, "internal-error", 500);
    return json({ ok: false, error: "Webhook processing failed." }, 500);
  }
}
