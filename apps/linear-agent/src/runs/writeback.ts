import { createHash, randomUUID } from "node:crypto";
import type { OutboxItem, OutboxKind } from "../outbox/index.ts";
import type { AppContext } from "./types.ts";
import { OWNER_BOUND_REJECTION_BODY } from "./types.ts";

/**
 * Stable UUID v4-shaped id from an arbitrary seed. Sets version=4 and
 * variant=10xx so Linear's AgentActivityCreateInput.id accepts it.
 */
export function deterministicUuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 32);
  const chars = hex.split("");
  chars[12] = "4";
  const variantNibble = Number.parseInt(chars[16] ?? "0", 16);
  chars[16] = ((variantNibble & 0x3) | 0x8).toString(16);
  const out = chars.join("");
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20, 32)}`;
}

/** Stable UUID so duplicate deliveries reuse the same preallocated Linear activity id. */
export function rejectionActivityId(organizationId: string, eventKey: string): string {
  return deterministicUuid(`rejection\0${organizationId}\0${eventKey}`);
}

export function responseActivityId(messageId: string): string {
  return deterministicUuid(`response\0${messageId}`);
}

export function thoughtActivityId(
  organizationId: string,
  agentSessionId: string,
): string {
  return deterministicUuid(`thought\0${organizationId}\0${agentSessionId}`);
}

function ensureActivity(
  ctx: AppContext,
  input: {
    organizationId: string;
    agentSessionId: string;
    kind: OutboxKind;
    externalId: string;
    body: string;
  },
): void {
  ctx.repos.outbox.ensureOutboxItem({
    organizationId: input.organizationId,
    agentSessionId: input.agentSessionId,
    kind: input.kind,
    externalId: input.externalId,
    payloadJson: JSON.stringify({ body: input.body }),
    now: ctx.now(),
  });
}

export function enqueueThought(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
  body: string,
  activityId: string = randomUUID(),
): string {
  ensureActivity(ctx, {
    organizationId,
    agentSessionId,
    kind: "thought",
    externalId: activityId,
    body,
  });
  return activityId;
}

export function enqueueResponse(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
  body: string,
  activityId: string = randomUUID(),
): string {
  ensureActivity(ctx, {
    organizationId,
    agentSessionId,
    kind: "response",
    externalId: activityId,
    body,
  });
  return activityId;
}

export function enqueueError(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
  body: string,
  activityId: string = randomUUID(),
): string {
  ensureActivity(ctx, {
    organizationId,
    agentSessionId,
    kind: "error",
    externalId: activityId,
    body,
  });
  return activityId;
}

/**
 * Deduplicated per (org, eventKey) via outbox external_id. Replaces the
 * prototype's prompt_rejection_notifications table.
 */
export function enqueueOwnerRejection(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
  eventKey: string,
  body: string = OWNER_BOUND_REJECTION_BODY,
): string {
  const externalId = rejectionActivityId(organizationId, eventKey);
  ensureActivity(ctx, {
    organizationId,
    agentSessionId,
    kind: "rejection",
    externalId,
    body,
  });
  return externalId;
}

export function enqueueExternalLink(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
  label: string,
  url: string,
  externalId: string = `link:${agentSessionId}`,
): string {
  ctx.repos.outbox.ensureOutboxItem({
    organizationId,
    agentSessionId,
    kind: "external_link",
    externalId,
    payloadJson: JSON.stringify({ label, url }),
    now: ctx.now(),
  });
  return externalId;
}

export function safeFailureMessage(message: string): string {
  let cleaned = "";
  for (const char of message) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) {
      cleaned += " ";
    } else {
      cleaned += char;
    }
  }
  return cleaned.replaceAll("`", "'").replace(/\s+/g, " ").trim().slice(0, 500);
}

export function linearFailureBody(message: string): string {
  return [
    "The Conductor run failed.",
    "",
    "```text",
    safeFailureMessage(message),
    "```",
    "",
    "Open the Conductor project setup, fix the reported problem, then start a new Agent Session.",
  ].join("\n");
}

export function terminalResponseBody(
  assistantResponse: string | null,
  routingUrl: string,
): string {
  const link = `[Open the Conductor workspace](${routingUrl})`;
  if (assistantResponse === null) {
    return `The Conductor run finished successfully. ${link}.`;
  }
  const boundedResponse = assistantResponse.trim().slice(0, 8_000);
  return `${boundedResponse}\n\n${link}`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown integration failure.";
}

/**
 * Fail the run without a visible Linear error activity. Used for launch-validity
 * ignores (dismissed/archived/ended/status) that must stay non-noisy.
 */
export function failRunQuiet(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
  message: string,
): void {
  if (ctx.shuttingDown) {
    return;
  }
  const now = ctx.now();
  ctx.db.transaction(() => {
    ctx.repos.runs.failRun(organizationId, agentSessionId, message, now);
    const active = ctx.repos.turns.getInFlightTurn(organizationId, agentSessionId);
    if (active !== null) {
      try {
        ctx.repos.turns.markFailed({
          organizationId,
          agentSessionId,
          messageId: active.messageId,
          now,
        });
      } catch {
        // Turn may already be terminal.
      }
    }
  })();
}

/** Fail the run and enqueue a single visible Linear error activity. */
export function failRunVisible(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
  message: string,
): void {
  if (ctx.shuttingDown) {
    return;
  }
  const now = ctx.now();
  ctx.db.transaction(() => {
    const transition = ctx.repos.runs.failRun(
      organizationId,
      agentSessionId,
      message,
      now,
    );
    if (transition.kind !== "advanced") {
      return;
    }
    const active = ctx.repos.turns.getInFlightTurn(organizationId, agentSessionId);
    if (active !== null) {
      try {
        ctx.repos.turns.markFailed({
          organizationId,
          agentSessionId,
          messageId: active.messageId,
          now,
        });
      } catch {
        // Turn may already be terminal.
      }
    }
    enqueueError(ctx, organizationId, agentSessionId, linearFailureBody(message));
  })();
}

export type OutboxDispatchDeps = {
  tokens: AppContext["tokens"];
};

/**
 * Outbox worker dispatcher: every Linear writeback goes through here.
 */
export function createOutboxDispatcher(
  deps: OutboxDispatchDeps,
): (item: OutboxItem) => Promise<void> {
  return async (item: OutboxItem): Promise<void> => {
    const client = await deps.tokens.getClient(item.organizationId);
    const payload: unknown = JSON.parse(item.payloadJson);

    switch (item.kind) {
      case "thought": {
        const body = requireBody(payload);
        await client.createThoughtActivity({
          activityId: item.externalId,
          agentSessionId: item.agentSessionId,
          body,
        });
        return;
      }
      case "response": {
        const body = requireBody(payload);
        await client.createResponseActivity({
          activityId: item.externalId,
          agentSessionId: item.agentSessionId,
          body,
        });
        return;
      }
      case "error": {
        const body = requireBody(payload);
        await client.createErrorActivity({
          activityId: item.externalId,
          agentSessionId: item.agentSessionId,
          body,
        });
        return;
      }
      case "rejection": {
        // Rejection uses a response activity so the owner-bound explanation is
        // visible in-session (matches prototype behavior).
        const body = requireBody(payload);
        await client.createResponseActivity({
          activityId: item.externalId,
          agentSessionId: item.agentSessionId,
          body,
        });
        return;
      }
      case "external_link": {
        const link = requireLink(payload);
        const existing = await client.readAgentSessionExternalLinks(item.agentSessionId);
        const alreadyAttached = existing.some(
          (entry) => entry.label === link.label && entry.url === link.url,
        );
        if (!alreadyAttached) {
          await client.attachExternalUrl({
            agentSessionId: item.agentSessionId,
            label: link.label,
            url: link.url,
          });
        }
        return;
      }
      default: {
        const _exhaustive: never = item.kind;
        throw new Error(`Unhandled outbox kind: ${_exhaustive}`);
      }
    }
  };
}

function requireBody(payload: unknown): string {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "body" in payload &&
    typeof payload.body === "string" &&
    payload.body.length > 0
  ) {
    return payload.body;
  }
  throw new Error("Outbox payload missing body string");
}

function requireLink(payload: unknown): { label: string; url: string } {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "label" in payload &&
    "url" in payload &&
    typeof payload.label === "string" &&
    typeof payload.url === "string" &&
    payload.label.length > 0 &&
    payload.url.length > 0
  ) {
    return { label: payload.label, url: payload.url };
  }
  throw new Error("Outbox payload missing label/url");
}
