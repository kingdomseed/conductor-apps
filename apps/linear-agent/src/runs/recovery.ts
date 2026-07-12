import { dispatchPendingTurn, provisionRun } from "./provision.ts";
import type { AppContext } from "./types.ts";
import {
  enqueueError,
  errorMessage,
  failRunVisible,
  linearFailureBody,
} from "./writeback.ts";

/** Cap cross-run provision concurrency during boot recovery (SPEC §6.9). */
const BOOT_RECOVERY_CONCURRENCY = 3;

function runInBackground(operation: Promise<void>): void {
  operation.catch((error: unknown) => {
    console.error("[runs/recovery] background failure", error);
  });
}

/**
 * Fire tasks in order with at most `concurrency` in flight. Completions schedule
 * the next queued task; the pool itself is not awaited by the caller.
 */
function runBoundedPool(tasks: Array<() => Promise<void>>, concurrency: number): void {
  if (tasks.length === 0) {
    return;
  }

  let nextIndex = 0;
  let inFlight = 0;

  const pump = (): void => {
    while (inFlight < concurrency && nextIndex < tasks.length) {
      const task = tasks[nextIndex];
      nextIndex += 1;
      if (task === undefined) {
        continue;
      }
      inFlight += 1;
      runInBackground(
        task().finally(() => {
          inFlight -= 1;
          pump();
        }),
      );
    }
  };

  pump();
}

/**
 * On boot: mark interrupted create-window runs ambiguous, resume un-provisioned
 * runs, re-activate ready/complete runs stuck with a sent turn, and dispatch
 * durable pending follow-ups on complete runs (SPEC §6.9).
 */
export function recoverOnBoot(ctx: AppContext): {
  ambiguous: number;
  resumed: number;
} {
  let ambiguous = 0;
  let resumed = 0;
  const toResume: Array<() => Promise<void>> = [];

  for (const phase of ["claimed", "acknowledged"] as const) {
    for (const run of ctx.repos.runs.listRunsByPhase(phase)) {
      if (run.createCalls > 0 && run.workspaceId === null) {
        ctx.repos.runs.markAmbiguous(run.organizationId, run.agentSessionId, ctx.now());
        enqueueError(
          ctx,
          run.organizationId,
          run.agentSessionId,
          linearFailureBody(
            "This Agent Session was interrupted while creating a Conductor workspace and cannot be safely retried. Start a new Agent Session.",
          ),
        );
        ambiguous += 1;
        continue;
      }
      toResume.push(() =>
        provisionRun(ctx, {
          organizationId: run.organizationId,
          agentSessionId: run.agentSessionId,
        }),
      );
      resumed += 1;
    }
  }

  for (const phase of ["target_bound", "linked", "ready"] as const) {
    for (const run of ctx.repos.runs.listRunsByPhase(phase)) {
      // F12: ready + sent turn never reached turn_active — advance so poller resumes.
      if (phase === "ready") {
        const inFlight = ctx.repos.turns.getInFlightTurn(
          run.organizationId,
          run.agentSessionId,
        );
        if (inFlight !== null) {
          if (inFlight.status === "sent") {
            ctx.repos.runs.advanceRunPhase(
              run.organizationId,
              run.agentSessionId,
              "turn_active",
              ctx.now(),
            );
          }
          // dispatching is reconciled by RunControlWorker before it becomes sent.
          resumed += 1;
          continue;
        }
      }
      toResume.push(() =>
        provisionRun(ctx, {
          organizationId: run.organizationId,
          agentSessionId: run.agentSessionId,
        }),
      );
      resumed += 1;
    }
  }

  // F11/F12: complete-phase runs with a sent turn or durable pending follow-up.
  for (const run of ctx.repos.runs.listRunsByPhase("complete")) {
    const inFlight = ctx.repos.turns.getInFlightTurn(
      run.organizationId,
      run.agentSessionId,
    );
    if (inFlight !== null) {
      if (inFlight.status === "sent") {
        ctx.repos.runs.advanceRunPhase(
          run.organizationId,
          run.agentSessionId,
          "turn_active",
          ctx.now(),
        );
      }
      resumed += 1;
      continue;
    }
    const pending = ctx.repos.turns.getPendingTurn(
      run.organizationId,
      run.agentSessionId,
    );
    if (pending !== null) {
      toResume.push(() =>
        dispatchPendingTurn(ctx, run.organizationId, run.agentSessionId).catch(
          (error: unknown) => {
            if (ctx.shuttingDown) {
              return;
            }
            failRunVisible(
              ctx,
              run.organizationId,
              run.agentSessionId,
              errorMessage(error),
            );
          },
        ),
      );
      resumed += 1;
    }
  }

  runBoundedPool(toResume, BOOT_RECOVERY_CONCURRENCY);

  // turn_active runs are resumed by SessionPoller; pending outbox by OutboxWorker.
  return { ambiguous, resumed };
}
