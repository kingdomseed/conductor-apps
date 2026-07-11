import { randomUUID } from "node:crypto";
import { highestSessionIndex } from "@conductor-apps/conductor-client";
import type { Run } from "../domain/types.ts";
import { buildInitialPrompt } from "../prompt/normalize.ts";
import { isTerminalPhase } from "./owner.ts";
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

  const marked = ctx.repos.turns.markSent({
    organizationId: run.organizationId,
    agentSessionId: run.agentSessionId,
    messageId,
    baselineSessionIndex: baseline,
    now,
  });
  if (marked.kind === "aborted") {
    // Owner stop (or other concurrent fail) won the race — do not createMessage
    // and do not fail the run again.
    return;
  }

  let currentRun = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId);
  if (ctx.shuttingDown || currentRun === null || isTerminalPhase(currentRun.phase)) {
    return;
  }
  if (currentRun.phase === "complete" || currentRun.phase === "ready") {
    ctx.repos.runs.advanceRunPhase(
      currentRun.organizationId,
      currentRun.agentSessionId,
      "turn_active",
      now,
    );
    currentRun = ctx.repos.runs.getRun(run.organizationId, run.agentSessionId);
    if (ctx.shuttingDown || currentRun === null || isTerminalPhase(currentRun.phase)) {
      return;
    }
  }

  const message = await ctx.conductor.createMessage({
    sessionId,
    messageId,
    message: body,
  });
  if (message.messageId !== messageId) {
    throw new Error("Conductor returned a different message id than preallocated.");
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

/** Settle every in-flight provision for this process/context (shutdown drain). */
export function drainInflightProvisions(
  ctx: AppContext,
): Promise<PromiseSettledResult<void>[]> {
  const inflight = inflightProvisions.get(ctx);
  if (inflight === undefined || inflight.size === 0) {
    return Promise.resolve([]);
  }
  return Promise.allSettled([...inflight.values()]);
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

    if (run.promptContext === null) {
      failRunVisible(
        ctx,
        run.organizationId,
        run.agentSessionId,
        "Linear's created event omitted promptContext.",
      );
      return;
    }

    if (run.phase === "claimed") {
      // The initial activity must be durable before slow Linear validation so
      // a delayed read cannot consume Linear's acknowledgement deadline.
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

    // Launch-validity before any Conductor create (F1/F2).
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

    run = reloadOrAbort(ctx, runKey);
    if (run === null) {
      return;
    }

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

    run = reloadOrAbort(ctx, runKey);
    if (run === null) {
      return;
    }

    if (run.workspaceId === null) {
      const recovered = await recoverTargetFromLinear(ctx, run);
      run = reloadOrAbort(ctx, runKey);
      if (run === null) {
        return;
      }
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
        switch (reservation.kind) {
          case "terminal":
            // Owner stop / failure already produced user-visible feedback.
            return;
          case "lost-race": {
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
            break;
          }
          case "reserved": {
            const createInput: { projectId: string; branch?: string } = {
              projectId: ctx.config.conductorProjectId,
            };
            if (ctx.config.conductorBranch !== undefined) {
              createInput.branch = ctx.config.conductorBranch;
            }
            const created = await ctx.conductor.createWorkspace(createInput);
            // Once Conductor returns a target, persist it even during shutdown.
            // Otherwise create_calls=1 with no target becomes ambiguous on boot.
            run = ctx.repos.runs.getRun(runKey.organizationId, runKey.agentSessionId);
            if (run === null) {
              return;
            }
            run = bindProvisionedTarget(
              ctx,
              run,
              created.workspaceId,
              created.sessionId,
              created.deepLink,
            );
            if (ctx.shuttingDown) {
              return;
            }
            await applyLinearWorkspaceName(ctx, created.workspaceId);
            break;
          }
          default: {
            const _exhaustive: never = reservation;
            return _exhaustive;
          }
        }
      }
    } else {
      requireBoundTarget(run);
    }

    run = reloadOrAbort(ctx, runKey);
    if (run === null) {
      return;
    }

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
      run = reloadOrAbort(ctx, runKey);
      if (run === null) {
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

    run = reloadOrAbort(ctx, runKey);
    if (run === null) {
      return;
    }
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

/** Reload run after an await; abort quietly when terminal or shutting down. */
function reloadOrAbort(
  ctx: AppContext,
  runKey: { organizationId: string; agentSessionId: string },
): Run | null {
  if (ctx.shuttingDown) {
    return null;
  }
  const run = ctx.repos.runs.getRun(runKey.organizationId, runKey.agentSessionId);
  if (run === null || isTerminalPhase(run.phase)) {
    return null;
  }
  return run;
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
    if (run.phase === "ready") {
      ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "turn_active",
        ctx.now(),
      );
    }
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
  const initial = ctx.repos.turns.createPendingTurn({
    organizationId: run.organizationId,
    agentSessionId: run.agentSessionId,
    messageId,
    body,
    kind: "initial",
    now: ctx.now(),
    replaceExistingPending: false,
  });

  await sendTurnPrompt(ctx, run, target.sessionId, initial.messageId, initial.body);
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
  if (ctx.repos.turns.getActiveTurn(organizationId, agentSessionId) !== null) {
    return;
  }
  const target = requireBoundTarget(run);
  const pending = ctx.repos.turns.getPendingTurn(organizationId, agentSessionId);
  if (pending === null) {
    return;
  }
  await sendTurnPrompt(ctx, run, target.sessionId, pending.messageId, pending.body);
}
