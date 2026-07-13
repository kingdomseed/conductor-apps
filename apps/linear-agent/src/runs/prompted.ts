import { randomUUID } from "node:crypto";
import type { ParsedAgentSessionEvent } from "../webhooks/schemas.ts";
import {
  checkRunOwner,
  isFollowupQueuePhase,
  isStopCommand,
  isTerminalPhase,
} from "./owner.ts";
import { dispatchPendingTurn, provisionRun } from "./provision.ts";
import type { AppContext, EventResult } from "./types.ts";
import {
  deterministicUuid,
  enqueueError,
  enqueueOwnerRejection,
  enqueueResponse,
  errorMessage,
  failRunVisible,
} from "./writeback.ts";

function runInBackground(operation: Promise<void>): void {
  operation.catch((error: unknown) => {
    console.error("[runs/prompted] background failure", error);
  });
}

async function routeOwnerPrompt(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
): Promise<void> {
  try {
    await dispatchPendingTurn(ctx, organizationId, agentSessionId);
  } catch (error) {
    if (ctx.shuttingDown) {
      return;
    }
    failRunVisible(ctx, organizationId, agentSessionId, errorMessage(error));
  }
}

function isStopRequest(
  event: Extract<ParsedAgentSessionEvent, { kind: "prompted" }>,
): boolean {
  if (event.agentActivitySignal === "stop") {
    return true;
  }
  return event.agentActivityBody !== null && isStopCommand(event.agentActivityBody);
}

/**
 * Handle AgentSessionEvent `prompted`: owner binding, stop commands, queue or
 * dispatch follow-up turns (SPEC §6.5, §8.1).
 */
export function handlePrompted(
  ctx: AppContext,
  event: Extract<ParsedAgentSessionEvent, { kind: "prompted" }>,
): EventResult {
  const eventKey = `prompted:${event.agentActivityId}`;
  const prior = ctx.repos.processedEvents.getOutcome(event.organizationId, eventKey);
  if (prior !== null) {
    const run = ctx.repos.runs.getRun(event.organizationId, event.agentSessionId);
    if (run !== null && prior === "prompted-owner-accepted") {
      runInBackground(routeOwnerPrompt(ctx, event.organizationId, event.agentSessionId));
    } else if (run !== null && prior === "prompted-owner-queued") {
      const activeTurn = ctx.repos.turns.getInFlightTurn(
        event.organizationId,
        event.agentSessionId,
      );
      if (activeTurn === null) {
        if (run.phase === "complete") {
          runInBackground(
            routeOwnerPrompt(ctx, event.organizationId, event.agentSessionId),
          );
        } else if (!isTerminalPhase(run.phase) && run.phase !== "turn_active") {
          runInBackground(
            provisionRun(ctx, {
              organizationId: event.organizationId,
              agentSessionId: event.agentSessionId,
            }),
          );
        }
      }
    }
    return { outcome: `duplicate:${prior}`, status: 200 };
  }

  const run = ctx.repos.runs.getRun(event.organizationId, event.agentSessionId);
  if (run === null) {
    const outcome = "prompted-rejected-missing-run";
    ctx.db.transaction(() => {
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
      enqueueResponse(
        ctx,
        event.organizationId,
        event.agentSessionId,
        "No Conductor run exists for this Agent Session yet. Delegate the issue to the agent (or mention it) to start a new session, then send follow-ups there.",
      );
    })();
    return { outcome, status: 200 };
  }

  const ownerCheck = checkRunOwner(run, event.agentActivityUserId);
  if (ownerCheck.kind === "reject") {
    const outcome =
      ownerCheck.reason === "missing-user"
        ? "prompted-rejected-missing-user"
        : "prompted-rejected-different-user";
    ctx.db.transaction(() => {
      enqueueOwnerRejection(ctx, event.organizationId, event.agentSessionId, eventKey);
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
    })();
    return { outcome, status: 200 };
  }

  const stopRequest = isStopRequest(event);

  // A repeated Stop with a new Linear activity id remains idempotent after the
  // first Stop made the run terminal. It must not create a terminal error.
  if (
    isTerminalPhase(run.phase) &&
    stopRequest &&
    run.failureMessage === "Stopped by owner."
  ) {
    const outcome = "prompted-stop-accepted";
    ctx.db.transaction(() => {
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
      ctx.repos.runs.requestCancellation(
        event.organizationId,
        event.agentSessionId,
        ctx.now(),
      );
    })();
    return { outcome, status: 200 };
  }

  if (isTerminalPhase(run.phase)) {
    const outcome = `prompted-rejected-run-${run.phase}`;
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
        run.failureMessage !== null
          ? `This Agent Session already ended (${run.phase}): ${run.failureMessage}`
          : `This Agent Session already ended (${run.phase}) and cannot accept follow-ups. Start a new Agent Session.`,
        deterministicUuid(`terminal-prompt-error\0${event.organizationId}\0${eventKey}`),
      );
    })();
    return { outcome, status: 200 };
  }

  // Linear stop signal may arrive with an empty body — halt before empty rejection.
  if (stopRequest) {
    const outcome = "prompted-stop-accepted";
    ctx.db.transaction(() => {
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
      const now = ctx.now();
      const openTurns = [
        ...ctx.repos.turns.listPendingTurns(event.organizationId, event.agentSessionId),
        ctx.repos.turns.getInFlightTurn(event.organizationId, event.agentSessionId),
      ];
      for (const turn of openTurns) {
        if (turn === null) {
          continue;
        }
        try {
          ctx.repos.turns.markFailed({
            organizationId: event.organizationId,
            agentSessionId: event.agentSessionId,
            messageId: turn.messageId,
            now,
          });
        } catch {
          // already terminal
        }
      }
      ctx.repos.runs.failRun(
        event.organizationId,
        event.agentSessionId,
        "Stopped by owner.",
        now,
      );
      ctx.repos.runs.requestCancellation(event.organizationId, event.agentSessionId, now);
    })();
    return { outcome, status: 200 };
  }

  if (event.agentActivityBody === null || event.agentActivityBody.trim().length === 0) {
    const outcome = "prompted-rejected-invalid-activity";
    ctx.db.transaction(() => {
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
      enqueueResponse(
        ctx,
        event.organizationId,
        event.agentSessionId,
        "That follow-up was empty, so nothing was sent to Conductor. Send a non-empty message to continue.",
      );
    })();
    return { outcome, status: 200 };
  }

  const followUpBody = event.agentActivityBody;
  // A dispatching turn is in flight before createMessage returns and before the
  // run's complete → turn_active phase update.
  const activeTurn = ctx.repos.turns.getInFlightTurn(
    event.organizationId,
    event.agentSessionId,
  );

  // Queue-depth 1 pending turn (SPEC §8.1). Newer owner prompt replaces unsent.
  if (isFollowupQueuePhase(run.phase) || activeTurn !== null) {
    // Not ready for immediate dispatch — persist and wait for active turn to finish.
    // If still provisioning (no active turn yet), keep provisioning; pending fires later.
    const outcome = "prompted-owner-queued";
    ctx.db.transaction(() => {
      ctx.repos.turns.createPendingTurn({
        organizationId: event.organizationId,
        agentSessionId: event.agentSessionId,
        messageId: randomUUID(),
        body: followUpBody,
        now: ctx.now(),
      });
      ctx.repos.processedEvents.saveOutcome(
        event.organizationId,
        eventKey,
        outcome,
        ctx.now(),
      );
    })();
    if (activeTurn === null && run.phase !== "turn_active") {
      runInBackground(
        provisionRun(ctx, {
          organizationId: event.organizationId,
          agentSessionId: event.agentSessionId,
        }),
      );
    }
    return { outcome, status: 200 };
  }

  // phase === complete → dispatch follow-up immediately.
  const outcome = "prompted-owner-accepted";
  ctx.db.transaction(() => {
    const pendingTurnToPreserve = ctx.repos.turns.getPendingTurn(
      event.organizationId,
      event.agentSessionId,
    );
    ctx.repos.turns.createPendingTurn({
      organizationId: event.organizationId,
      agentSessionId: event.agentSessionId,
      messageId: randomUUID(),
      body: followUpBody,
      now: ctx.now(),
      ...(pendingTurnToPreserve === null
        ? {}
        : { preservePendingMessageId: pendingTurnToPreserve.messageId }),
    });
    ctx.repos.processedEvents.saveOutcome(
      event.organizationId,
      eventKey,
      outcome,
      ctx.now(),
    );
  })();
  runInBackground(routeOwnerPrompt(ctx, event.organizationId, event.agentSessionId));
  return { outcome, status: 200 };
}
