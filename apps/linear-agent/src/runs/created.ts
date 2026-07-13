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
 * Handle AgentSessionEvent `created`: claim + enqueue provisioning.
 * Fast path only — no Linear GraphQL or Conductor I/O in the synchronous
 * critical section after claim (SPEC §6.1–6.2). Launch-validity readback runs
 * inside provisionRun.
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
    const installation = await ctx.repos.installations.get(event.organizationId);
    ctx.db.transaction(() => {
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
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
    })();
    return { outcome, status: 200 };
  }

  if (!isDeployerOwner(ctx.config, event.organizationId, event.creatorId)) {
    const outcome = "created-rejected-unlinked-owner";
    const installation = await ctx.repos.installations.get(event.organizationId);
    ctx.db.transaction(() => {
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
      // Visible outcome for rejected created (SPEC §8.2) when we have an install.
      if (installation !== null) {
        enqueueOwnerRejection(ctx, event.organizationId, event.agentSessionId, eventKey);
      }
    })();
    return { outcome, status: 200 };
  }

  const installation = await ctx.repos.installations.get(event.organizationId);
  if (installation === null) {
    throw new Error("Linear installation not found for the webhook organization.");
  }

  // claimRun owns BEGIN IMMEDIATE — do not nest it in another transaction.
  const claim = ctx.repos.runs.claimRun({
    organizationId: event.organizationId,
    agentSessionId: event.agentSessionId,
    ownerLinearUserId: event.creatorId,
    ownerConductorUserId: ctx.conductorOwnerUserId,
    promptContext: event.promptContext,
    issueId: event.issueId,
    issueIdentifier: event.issueIdentifier,
    now: ctx.now(),
  });

  switch (claim.kind) {
    case "owner-conflict": {
      const outcome = "created-rejected-owner-conflict";
      ctx.db.transaction(() => {
        ctx.repos.processedEvents.saveOutcome(
          event.organizationId,
          eventKey,
          outcome,
          ctx.now(),
        );
        enqueueOwnerRejection(ctx, event.organizationId, event.agentSessionId, eventKey);
      })();
      return { outcome, status: 200 };
    }
    case "existing": {
      const outcome = `created-recovered-${claim.run.phase}`;
      if (
        claim.run.phase !== "complete" &&
        claim.run.phase !== "failed" &&
        claim.run.phase !== "ambiguous"
      ) {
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
      } else if (claim.run.phase === "ambiguous" && claim.run.failureMessage === null) {
        ctx.db.transaction(() => {
          ctx.repos.processedEvents.saveOutcome(
            event.organizationId,
            eventKey,
            outcome,
            ctx.now(),
          );
          enqueueError(
            ctx,
            event.organizationId,
            event.agentSessionId,
            linearFailureBody(
              "This Agent Session is in an ambiguous state and cannot be safely retried. Start a new Agent Session.",
            ),
          );
        })();
      } else {
        ctx.repos.processedEvents.saveOutcome(
          event.organizationId,
          eventKey,
          outcome,
          ctx.now(),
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
