import {
  agentSessionEventWebhookSchema,
  type ParsedAgentSessionEvent,
} from "./schemas.ts";

export class WebhookParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookParseError";
  }
}

/**
 * Parse a decoded AgentSessionEvent webhook body into a clean discriminated
 * union. Returns null when the payload is not a usable AgentSessionEvent shape.
 */
export function parseAgentSessionEvent(body: unknown): ParsedAgentSessionEvent | null {
  const result = agentSessionEventWebhookSchema.safeParse(body);
  if (!result.success) {
    return null;
  }

  const event = result.data;
  const base = {
    type: event.type,
    organizationId: event.organizationId,
    webhookId: event.webhookId,
    webhookTimestamp: event.webhookTimestamp,
    agentSessionId: event.agentSession.id,
    creatorId: event.agentSession.creatorId,
    issueId: event.agentSession.issue?.id ?? null,
    issueIdentifier: event.agentSession.issue?.identifier ?? null,
    promptContext: event.promptContext,
  };

  switch (event.action) {
    case "created":
      return {
        kind: "created",
        action: "created",
        ...base,
      };
    case "prompted": {
      if (event.agentActivity === null) {
        return null;
      }
      return {
        kind: "prompted",
        action: "prompted",
        ...base,
        agentActivityId: event.agentActivity.id,
        agentActivityUserId: event.agentActivity.userId,
        agentActivityBody: event.agentActivity.body,
        agentActivitySignal: event.agentActivity.signal,
      };
    }
    default:
      return {
        kind: "other",
        action: event.action,
        ...base,
        agentActivityId: event.agentActivity?.id ?? null,
        agentActivityUserId: event.agentActivity?.userId ?? null,
        agentActivityBody: event.agentActivity?.body ?? null,
        agentActivitySignal: event.agentActivity?.signal ?? null,
      };
  }
}

/** Parse or throw — for callers that treat malformed bodies as hard errors. */
export function parseAgentSessionEventOrThrow(body: unknown): ParsedAgentSessionEvent {
  const parsed = parseAgentSessionEvent(body);
  if (parsed === null) {
    throw new WebhookParseError("Invalid AgentSessionEvent webhook payload.");
  }
  return parsed;
}
