import { provisionRun } from "./provision.ts";
import type { AppContext } from "./types.ts";
import { enqueueError, linearFailureBody } from "./writeback.ts";

function runInBackground(operation: Promise<void>): void {
  operation.catch((error: unknown) => {
    console.error("[runs/recovery] background failure", error);
  });
}

/**
 * On boot: mark interrupted create-window runs ambiguous, resume un-provisioned
 * runs, and leave turn_active / outbox work to their workers (SPEC §6.9).
 */
export function recoverOnBoot(ctx: AppContext): {
  ambiguous: number;
  resumed: number;
} {
  let ambiguous = 0;
  let resumed = 0;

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
      runInBackground(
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
      runInBackground(
        provisionRun(ctx, {
          organizationId: run.organizationId,
          agentSessionId: run.agentSessionId,
        }),
      );
      resumed += 1;
    }
  }

  // turn_active runs are resumed by SessionPoller; pending outbox by OutboxWorker.
  return { ambiguous, resumed };
}
