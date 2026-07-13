import { createHmac, randomUUID } from "node:crypto";

export const TEST_WEBHOOK_SECRET = "test-linear-webhook-signing-secret";

export type CreatedWebhookInput = {
  organizationId: string;
  agentSessionId: string;
  ownerId: string;
  promptContext?: string | null;
  issueId?: string;
  issueIdentifier?: string;
  webhookTimestamp?: number;
  webhookId?: string;
  deliveryId?: string;
};

export type PromptedWebhookInput = {
  organizationId: string;
  agentSessionId: string;
  userId: string;
  activityId: string;
  body: string;
  signal?: string;
  webhookTimestamp?: number;
  webhookId?: string;
  deliveryId?: string;
};

export type SignedWebhook = {
  rawBody: string;
  signature: string;
  headers: Record<string, string>;
};

export function signWebhookBody(
  rawBody: string,
  secret: string = TEST_WEBHOOK_SECRET,
): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

export function buildCreatedWebhook(input: CreatedWebhookInput): SignedWebhook {
  const rawBody = JSON.stringify({
    action: "created",
    type: "AgentSessionEvent",
    organizationId: input.organizationId,
    webhookId: input.webhookId ?? randomUUID(),
    webhookTimestamp: input.webhookTimestamp ?? Date.now(),
    promptContext:
      input.promptContext === undefined
        ? '<issue identifier="TOM-65"><title>Safe smoke</title></issue>'
        : input.promptContext,
    agentSession: {
      id: input.agentSessionId,
      creatorId: input.ownerId,
      issue: {
        id: input.issueId ?? "issue-tom-65",
        identifier: input.issueIdentifier ?? "TOM-65",
      },
    },
  });
  const signature = signWebhookBody(rawBody);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "linear-signature": signature,
  };
  if (input.deliveryId !== undefined) {
    headers["linear-delivery"] = input.deliveryId;
  }
  return { rawBody, signature, headers };
}

export function buildPromptedWebhook(input: PromptedWebhookInput): SignedWebhook {
  const agentActivity: {
    id: string;
    userId: string;
    content: { type: string; body: string };
    signal?: string;
  } = {
    id: input.activityId,
    userId: input.userId,
    content: { type: "prompt", body: input.body },
  };
  if (input.signal !== undefined) {
    agentActivity.signal = input.signal;
  }
  const rawBody = JSON.stringify({
    action: "prompted",
    type: "AgentSessionEvent",
    organizationId: input.organizationId,
    webhookId: input.webhookId ?? randomUUID(),
    webhookTimestamp: input.webhookTimestamp ?? Date.now(),
    agentSession: { id: input.agentSessionId },
    agentActivity,
  });
  const signature = signWebhookBody(rawBody);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "linear-signature": signature,
  };
  if (input.deliveryId !== undefined) {
    headers["linear-delivery"] = input.deliveryId;
  }
  return { rawBody, signature, headers };
}

export async function postWebhook(
  baseUrl: string,
  signed: SignedWebhook,
): Promise<Response> {
  return await fetch(`${baseUrl}/webhooks/linear`, {
    method: "POST",
    headers: signed.headers,
    body: signed.rawBody,
  });
}

export async function postRawWebhook(
  baseUrl: string,
  input: {
    rawBody: string | Uint8Array;
    headers?: Record<string, string>;
  },
): Promise<Response> {
  return await fetch(`${baseUrl}/webhooks/linear`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...input.headers,
    },
    body: input.rawBody,
  });
}
