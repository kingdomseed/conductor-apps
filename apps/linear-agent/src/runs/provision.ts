import { randomUUID } from "node:crypto";
import { highestSessionIndex } from "@conductor-apps/conductor-client";
import type { Run } from "../domain/types.ts";
import { buildInitialPrompt } from "../prompt/normalize.ts";
import {
  recoverTargetFromLinear,
  routingUrlForRun,
  validateLaunchSession,
} from "./provision-launch.ts";
import {
  applyLinearWorkspaceName,
  bindProvisionedTarget,
  requireBoundTarget,
  waitForProvisionedTarget,
  waitForWorkspaceReady,
} from "./provision-target.ts";
import type { AppContext } from "./types.ts";
import { OPEN_IN_CONDUCTOR_LABEL, THOUGHT_BODY } from "./types.ts";
import {
  enqueueError,
  enqueueExternalLink,
  enqueueThought,
  errorMessage,
  failRunVisible,
  linearFailureBody,
  thoughtActivityId,
} from "./writeback.ts";

export { routingUrlForRun } from "./provision-launch.ts";

async function sendTurnPrompt(
  ctx: AppContext,
  run: Run,
  sessionId: string,
  messageId: string,
  body: string,
): Promise<void> {
  const messages = await ctx.conductor.listSessionMessages(sessionId);
  const baseline = highestSessionIndex(messages);
  const now = ctx.now();

  ctx.repos.turns.markSent({
    organizationId: run.organizationId,
    agentSessionId: run.agentSessionId,
    messageId,
    baselineSessionIndex: baseline,
    now,
  });

  const message = await ctx.conductor.createMessage({
    sessionId,
    messageId,
    message: body,
  });
  if (message.messageId !== messageId) {
    throw new Error("Conductor returned a different message id than preallocated.");
  }

  if (run.phase === "complete" || run.phase === "ready") {
    ctx.repos.runs.advanceRunPhase(
      run.organizationId,
      run.agentSessionId,
      "turn_active",
      now,
    );
  }
}

/**
 * One provisioner per run per process: duplicate `created` deliveries and
 * recovery re-enqueues join the in-flight provision instead of racing it
 * (double readiness pollers, double initial prompt).
 */
const inflightProvisions = new WeakMap<AppContext, Map<string, Promise<void>>>();

export function provisionRun(
  ctx: AppContext,
  runKey: { organizationId: string; agentSessionId: string },
): Promise<void> {
  let inflight = inflightProvisions.get(ctx);
  if (inflight === undefined) {
    inflight = new Map();
    inflightProvisions.set(ctx, inflight);
  }
  const key = `${runKey.organizationId}\0${runKey.agentSessionId}`;
  const existing = inflight.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const task = provisionRunExclusive(ctx, runKey).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}

async function provisionRunExclusive(
  ctx: AppContext,
  runKey: { organizationId: string; agentSessionId: string },
): Promise<void> {
  if (ctx.shuttingDown) {
    return;
  }
  try {
    let run = ctx.repos.runs.getRun(runKey.organizationId, runKey.agentSessionId);
    if (run === null) {
      throw new Error("Claimed run disappeared before provisioning.");
    }

    // Launch-validity before thought / Conductor create (F1/F2).
    if (
      run.phase === "claimed" ||
      run.phase === "acknowledged" ||
      (run.workspaceId === null &&
        run.phase !== "failed" &&
        run.phase !== "ambiguous" &&
        run.phase !== "complete")
    ) {
      const validated = await validateLaunchSession(ctx, run);
      if (validated.kind === "rejected") {
        return;
      }
      run = validated.run;
    }

    if (run.phase === "claimed") {
      // Thought + phase advance are atomic so a crash cannot leave phase=claimed
      // after the session has already been acknowledged in Linear.
      const organizationId = run.organizationId;
      const agentSessionId = run.agentSessionId;
      ctx.db.transaction(() => {
        enqueueThought(
          ctx,
          organizationId,
          agentSessionId,
          THOUGHT_BODY,
          thoughtActivityId(organizationId, agentSessionId),
        );
        ctx.repos.runs.advanceRunPhase(
          organizationId,
          agentSessionId,
          "acknowledged",
          ctx.now(),
        );
      })();
      run = ctx.repos.runs.getRun(organizationId, agentSessionId) ?? run;
    }

    run = ctx.repos.runs.getRun(runKey.organizationId, runKey.agentSessionId) ?? run;

    if (run.workspaceId === null) {
      if (run.createCalls > 0) {
        const bound = await waitForProvisionedTarget(
          ctx,
          run.organizationId,
          run.agentSessionId,
        );
        if (bound !== null) {
          run = bound;
        } else {
          ctx.repos.runs.markAmbiguous(run.organizationId, run.agentSessionId, ctx.now());
          enqueueError(
            ctx,
            run.organizationId,
            run.agentSessionId,
            linearFailureBody(
              "This Agent Session was interrupted while creating a Conductor workspace and cannot be safely retried. Start a new Agent Session.",
            ),
          );
          return;
        }
      }
    }

    run = ctx.repos.runs.getRun(runKey.organizationId, runKey.agentSessionId) ?? run;

    if (run.workspaceId === null) {
      const recovered = await recoverTargetFromLinear(ctx, run);
      if (recovered !== null) {
        run = bindProvisionedTarget(
          ctx,
          run,
          recovered.workspaceId,
          recovered.sessionId,
          recovered.deepLink,
        );
      } else {
        const reservation = ctx.repos.runs.tryReserveWorkspaceCreate(
          run.organizationId,
          run.agentSessionId,
          ctx.now(),
        );
        if (reservation.kind === "lost-race") {
          const bound = await waitForProvisionedTarget(
            ctx,
            run.organizationId,
            run.agentSessionId,
          );
          if (bound === null) {
            ctx.repos.runs.markAmbiguous(
              run.organizationId,
              run.agentSessionId,
              ctx.now(),
            );
            enqueueError(
              ctx,
              run.organizationId,
              run.agentSessionId,
              linearFailureBody(
                "This Agent Session was interrupted while creating a Conductor workspace and cannot be safely retried. Start a new Agent Session.",
              ),
            );
            return;
          }
          run = bound;
        } else {
          const createInput: { projectId: string; branch?: string } = {
            projectId: ctx.config.conductorProjectId,
          };
          if (ctx.config.conductorBranch !== undefined) {
            createInput.branch = ctx.config.conductorBranch;
          }
          const created = await ctx.conductor.createWorkspace(createInput);
          run = bindProvisionedTarget(
            ctx,
            run,
            created.workspaceId,
            created.sessionId,
            created.deepLink,
          );
          await applyLinearWorkspaceName(ctx, created.workspaceId);
        }
      }
    } else {
      requireBoundTarget(run);
    }

    run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;

    if (run.phase === "acknowledged" && run.workspaceId !== null) {
      ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "target_bound",
        ctx.now(),
      );
      run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    }

    if (run.phase === "target_bound") {
      const url = routingUrlForRun(ctx, run);
      enqueueExternalLink(
        ctx,
        run.organizationId,
        run.agentSessionId,
        OPEN_IN_CONDUCTOR_LABEL,
        url,
      );
      ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "linked",
        ctx.now(),
      );
      run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    }

    if (run.phase === "linked") {
      const target = requireBoundTarget(run);
      const ready = await waitForWorkspaceReady(ctx, run, target.workspaceId);
      if (ready === "failed") {
        return;
      }
      ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "ready",
        ctx.now(),
      );
      run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    }

    run = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId) ?? run;
    if (run.phase === "ready") {
      await startInitialTurn(ctx, run);
    }
  } catch (error) {
    if (ctx.shuttingDown) {
      return;
    }
    failRunVisible(
      ctx,
      runKey.organizationId,
      runKey.agentSessionId,
      errorMessage(error),
    );
  }
}

async function startInitialTurn(ctx: AppContext, run: Run): Promise<void> {
  const target = requireBoundTarget(run);
  if (run.promptContext === null) {
    failRunVisible(
      ctx,
      run.organizationId,
      run.agentSessionId,
      "Linear's created event omitted promptContext.",
    );
    return;
  }

  if (ctx.repos.turns.getActiveTurn(run.organizationId, run.agentSessionId) !== null) {
    return;
  }

  // Resume a durable pending initial after crash (never memory-only follow-up).
  const existingInitial = ctx.repos.turns.getPendingInitialTurn(
    run.organizationId,
    run.agentSessionId,
  );
  if (existingInitial !== null) {
    await sendTurnPrompt(
      ctx,
      run,
      target.sessionId,
      existingInitial.messageId,
      existingInitial.body,
    );
    return;
  }

  const messageId = randomUUID();
  const body = buildInitialPrompt({
    instruction: ctx.config.conductorInitialInstruction,
    promptContext: run.promptContext,
  });

  // Insert initial without deleting any early owner follow-up (F9).
  ctx.repos.turns.createPendingTurn({
    organizationId: run.organizationId,
    agentSessionId: run.agentSessionId,
    messageId,
    body,
    kind: "initial",
    now: ctx.now(),
    replaceExistingPending: false,
  });

  await sendTurnPrompt(ctx, run, target.sessionId, messageId, body);
}

/** Dispatch a queued owner follow-up once the prior turn has completed. */
export async function dispatchPendingTurn(
  ctx: AppContext,
  organizationId: string,
  agentSessionId: string,
): Promise<void> {
  const run = ctx.repos.runs.getRun(organizationId, agentSessionId);
  if (run === null) {
    return;
  }
  if (run.phase !== "complete" && run.phase !== "ready") {
    return;
  }
  const target = requireBoundTarget(run);
  const pending = ctx.repos.turns.getPendingTurn(organizationId, agentSessionId);
  if (pending === null) {
    return;
  }
  await sendTurnPrompt(ctx, run, target.sessionId, pending.messageId, pending.body);
}
