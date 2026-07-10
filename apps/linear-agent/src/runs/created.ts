import type { ParsedAgentSessionEvent } from "../webhooks/schemas.ts";
import { isDeployerOwner } from "./owner.ts";
import { provisionRun } from "./provision.ts";
import type { AppContext, EventResult } from "./types.ts";
import { enqueueError, enqueueOwnerRejection, linearFailureBody } from "./writeback.ts";

function runInBackground(operation: Promise<void>): void {
  operation.catch((error: unknown) => {
    console.error("[runs/created] background failure", error);
  });
}

/**
 * Handle AgentSessionEvent `created`: launch-validity gate, claim, enqueue
 * provisioning. Fast path only — no Conductor create in this function's
 * synchronous critical section after claim (SPEC §6.1–6.2).
 */
export async function handleCreated(
  ctx: AppContext,
  event: Extract<ParsedAgentSessionEvent, { kind: "created" }>,
): Promise<EventResult> {
  const eventKey = `created:${event.agentSessionId}`;
  const prior = ctx.repos.processedEvents.getOutcome(event.organizationId, eventKey);
  if (prior !== null) {
    // Duplicate delivery for an incomplete run re-enqueues recovery (SPEC §6.8).
    const existing = ctx.repos.runs.getRun(event.organizationId, event.agentSessionId);
    if (
      existing !== null &&
      existing.phase !== "complete" &&
      existing.phase !== "failed" &&
      existing.phase !== "ambiguous"
    ) {
      runInBackground(
        provisionRun(ctx, {
          organizationId: event.organizationId,
          agentSessionId: event.agentSessionId,
        }),
      );
    }
    return { outcome: `duplicate:${prior}`, status: 200 };
  }

  if (event.creatorId === null) {
    const outcome = "created-rejected-missing-owner";
    ctx.repos.processedEvents.saveOutcome(
      event.organizationId,
      eventKey,
      outcome,
      ctx.now(),
    );
    const installation = await ctx.repos.installations.get(event.organizationId);
    if (installation !== null) {
      enqueueError(
        ctx,
        event.organizationId,
        event.agentSessionId,
        linearFailureBody(
          "Linear's created event omitted the Agent Session creator. This deployment cannot claim the session without an owner.",
        ),
      );
    }
    return { outcome, status: 200 };
  }

  if (!isDeployerOwner(ctx.config, event.organizationId, event.creatorId)) {
    const outcome = "created-rejected-unlinked-owner";
    ctx.repos.processedEvents.saveOutcome(
      event.organizationId,
      eventKey,
      outcome,
      ctx.now(),
    );
    // Visible outcome for rejected created (SPEC §8.2) when we have an install.
    const installation = await ctx.repos.installations.get(event.organizationId);
    if (installation !== null) {
      enqueueOwnerRejection(ctx, event.organizationId, event.agentSessionId, eventKey);
    }
    return { outcome, status: 200 };
  }

  const installation = await ctx.repos.installations.get(event.organizationId);
  if (installation === null) {
    throw new Error("Linear installation not found for the webhook organization.");
  }

  const client = await ctx.tokens.getClient(event.organizationId);
  const currentSession = await client.readAgentSession(event.agentSessionId);

  let unavailableOutcome: string | null = null;
  if (currentSession === null) {
    unavailableOutcome = "created-ignored-current-session-missing";
  } else if (currentSession.appUserId !== installation.appUserId) {
    unavailableOutcome = "created-rejected-current-session-app-mismatch";
  } else if (currentSession.dismissedAt !== null) {
    unavailableOutcome = "created-ignored-current-session-dismissed";
  } else if (currentSession.archivedAt !== null) {
    unavailableOutcome = "created-ignored-current-session-archived";
  } else if (currentSession.endedAt !== null) {
    unavailableOutcome = "created-ignored-current-session-ended";
  } else if (currentSession.status !== "pending") {
    unavailableOutcome = `created-ignored-current-session-status-${currentSession.status}`;
  }

  if (unavailableOutcome !== null) {
    ctx.repos.processedEvents.saveOutcome(
      event.organizationId,
      eventKey,
      unavailableOutcome,
      ctx.now(),
    );
    return { outcome: unavailableOutcome, status: 200 };
  }

  const claim = ctx.repos.runs.claimRun({
    organizationId: event.organizationId,
    agentSessionId: event.agentSessionId,
    ownerLinearUserId: event.creatorId,
    ownerConductorUserId: ctx.conductorOwnerUserId,
    promptContext: event.promptContext,
    issueIdentifier: event.issueIdentifier,
    now: ctx.now(),
  });

  switch (claim.kind) {
    case "owner-conflict": {
      const outcome = "created-rejected-owner-conflict";
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
      enqueueOwnerRejection(ctx, event.organizationId, event.agentSessionId, eventKey);
      return { outcome, status: 200 };
    }
    case "existing": {
      const outcome = `created-recovered-${claim.run.phase}`;
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
      if (
        claim.run.phase !== "complete" &&
        claim.run.phase !== "failed" &&
        claim.run.phase !== "ambiguous"
      ) {
        runInBackground(
          provisionRun(ctx, {
            organizationId: event.organizationId,
            agentSessionId: event.agentSessionId,
          }),
        );
      } else if (claim.run.phase === "ambiguous" && claim.run.failureMessage === null) {
        enqueueError(
          ctx,
          event.organizationId,
          event.agentSessionId,
          linearFailureBody(
            "This Agent Session is in an ambiguous state and cannot be safely retried. Start a new Agent Session.",
          ),
        );
      }
      return { outcome, status: 200 };
    }
    case "new": {
      const outcome = "created-accepted";
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
      runInBackground(
        provisionRun(ctx, {
          organizationId: event.organizationId,
          agentSessionId: event.agentSessionId,
        }),
      );
      return { outcome, status: 200 };
    }
    default: {
      const _exhaustive: never = claim;
      return _exhaustive;
    }
  }
}
