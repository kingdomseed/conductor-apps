import {
  ConductorApiError,
  type ConductorTranscriptMessage,
  highestSessionIndex,
  messageIdSchema,
  sessionIdSchema,
} from "@conductor-apps/conductor-client";
import type { Run, Turn } from "../domain/types.ts";
import { hasInflightProvision } from "./provision.ts";
import {
  acceptReconciledTurn,
  hasInflightMessagePost,
  resubmitDispatchingTurn,
} from "./turn-dispatch.ts";
import type { AppContext } from "./types.ts";
import {
  deterministicUuid,
  enqueueResponse,
  errorMessage,
  failRunVisible,
} from "./writeback.ts";

const MAX_CONTROL_BACKOFF_MS = 60_000;
const TESTABLE_MIN_BACKOFF_MS = 50;
const STOPPED_BODY =
  "Stopped. This Agent Session will not send further work to Conductor.";

function stopResponseActivityId(run: Run): string {
  return deterministicUuid(`stop-response\0${run.organizationId}\0${run.agentSessionId}`);
}

export type RunControlWorkerOptions = {
  ctx: AppContext;
  pollIntervalMs?: number;
};

/**
 * Reconciles durable message dispatches and owner-requested cancellation.
 * Cancellation runs first so a locally winning Stop cannot be overtaken by
 * recovery of an older dispatching turn.
 */
export class RunControlWorker {
  readonly #ctx: AppContext;
  readonly #pollIntervalMs: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #tickPromise: Promise<void> | null = null;

  constructor(options: RunControlWorkerOptions) {
    this.#ctx = options.ctx;
    this.#pollIntervalMs =
      options.pollIntervalMs ?? options.ctx.config.conductorSessionPollMs;
  }

  start(): void {
    if (this.#timer !== null) {
      return;
    }
    void this.tick();
    this.#timer = setInterval(() => {
      void this.tick();
    }, this.#pollIntervalMs);
  }

  stop(): void {
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  drain(): Promise<void> {
    return this.#tickPromise ?? Promise.resolve();
  }

  tick(): Promise<void> {
    if (this.#tickPromise !== null) {
      return this.#tickPromise;
    }
    this.#tickPromise = this.tickExclusive()
      .catch((error: unknown) => {
        console.error("[run-control]", error);
      })
      .finally(() => {
        this.#tickPromise = null;
      });
    return this.#tickPromise;
  }

  private async tickExclusive(): Promise<void> {
    if (this.#ctx.shuttingDown) {
      return;
    }

    for (const run of this.#ctx.repos.runs.listCancellationsDue(this.#ctx.now())) {
      await this.processCancellation(run);
      if (this.#ctx.shuttingDown) {
        return;
      }
    }

    for (const turn of this.#ctx.repos.turns.listDispatchingTurns()) {
      await this.reconcileDispatch(turn);
      if (this.#ctx.shuttingDown) {
        return;
      }
    }
  }

  private retryDelay(run: Run): number {
    const base = Math.max(this.#pollIntervalMs, TESTABLE_MIN_BACKOFF_MS);
    return Math.min(
      base * 2 ** Math.min(run.cancellationAttempts, 10),
      MAX_CONTROL_BACKOFF_MS,
    );
  }

  private recordCancellationRetry(run: Run, message: string, sent: boolean): void {
    const now = this.#ctx.now();
    this.#ctx.repos.runs.recordCancellationAttempt({
      organizationId: run.organizationId,
      agentSessionId: run.agentSessionId,
      sent,
      nextAttemptAt: now + this.retryDelay(run),
      lastError: message,
      now,
    });
  }

  private completeCancellation(run: Run): void {
    const now = this.#ctx.now();
    this.#ctx.db.transaction(() => {
      const result = this.#ctx.repos.runs.completeCancellation(
        run.organizationId,
        run.agentSessionId,
        now,
      );
      if (result.kind !== "recorded") {
        return;
      }
      enqueueResponse(
        this.#ctx,
        run.organizationId,
        run.agentSessionId,
        STOPPED_BODY,
        stopResponseActivityId(run),
      );
    })();
  }

  private async processCancellation(run: Run): Promise<void> {
    if (hasInflightMessagePost(this.#ctx, run)) {
      return;
    }
    if (this.#ctx.shuttingDown) {
      return;
    }

    const current = this.#ctx.repos.runs.getRun(run.organizationId, run.agentSessionId);
    if (current === null || current.cancellationCompletedAt !== null) {
      return;
    }

    if (current.conductorSessionId === null) {
      // A bound session is required before any message POST. Once local
      // provisioning settles (or after restart), an unbound run has no remote
      // work to cancel—even if an indeterminate create left an empty workspace.
      if (hasInflightProvision(this.#ctx, current)) {
        return;
      }
      this.completeCancellation(current);
      return;
    }

    try {
      if (current.cancellationSentAt === null) {
        const result = await this.#ctx.conductor.sessions.cancel({
          sessionId: sessionIdSchema.parse(current.conductorSessionId),
        });
        if (this.#ctx.shuttingDown) {
          return;
        }
        if (
          result.sessionId !== current.conductorSessionId ||
          (current.workspaceId !== null && result.workspaceId !== current.workspaceId)
        ) {
          throw new Error("Conductor returned cancellation state for a different run.");
        }
        if (result.status === "idle") {
          this.#ctx.repos.runs.recordCancellationAttempt({
            organizationId: current.organizationId,
            agentSessionId: current.agentSessionId,
            sent: true,
            nextAttemptAt: this.#ctx.now(),
            lastError: null,
            now: this.#ctx.now(),
          });
          this.completeCancellation(current);
          return;
        }
        this.recordCancellationRetry(
          current,
          `Cancellation accepted; Conductor session is still ${result.status}.`,
          true,
        );
        return;
      }

      const status = await this.#ctx.conductor.sessions.status({
        sessionId: sessionIdSchema.parse(current.conductorSessionId),
      });
      if (this.#ctx.shuttingDown) {
        return;
      }
      if (
        status.sessionId !== current.conductorSessionId ||
        (current.workspaceId !== null && status.workspaceId !== current.workspaceId)
      ) {
        throw new Error("Conductor returned session status for a different run.");
      }
      if (status.status === "idle") {
        this.completeCancellation(current);
        return;
      }
      this.recordCancellationRetry(
        current,
        `Waiting for canceled Conductor session to become idle (currently ${status.status}).`,
        false,
      );
    } catch (error) {
      if (this.#ctx.shuttingDown) {
        return;
      }
      this.recordCancellationRetry(current, errorMessage(error), false);
      console.error(
        `[run-control] cancellation retry for ${current.agentSessionId}`,
        errorMessage(error),
      );
    }
  }

  private dispatchAbsenceGraceMs(): number {
    return Math.max(this.#pollIntervalMs * 2, TESTABLE_MIN_BACKOFF_MS);
  }

  private async reconcileDispatch(turn: Turn): Promise<void> {
    const run = this.#ctx.repos.runs.getRun(turn.organizationId, turn.agentSessionId);
    if (run === null || run.conductorSessionId === null || run.phase === "failed") {
      return;
    }

    try {
      const existing = await this.#ctx.conductor.messages.get({
        messageId: messageIdSchema.parse(turn.messageId),
      });
      if (this.#ctx.shuttingDown) {
        return;
      }
      if (
        existing.id !== turn.messageId ||
        existing.sessionId !== run.conductorSessionId
      ) {
        throw new Error("Conductor returned a different message during reconciliation.");
      }
      acceptReconciledTurn(this.#ctx, run, turn.messageId);
      return;
    } catch (error) {
      if (!(error instanceof ConductorApiError) || error.status !== 404) {
        console.error(
          `[run-control] message reconciliation deferred for ${turn.messageId}`,
          errorMessage(error),
        );
        return;
      }
    }
    if (this.#ctx.shuttingDown) {
      return;
    }

    const currentTurn = this.#ctx.repos.turns.getByMessageId(turn.messageId);
    if (currentTurn?.status !== "dispatching") {
      return;
    }
    if (currentTurn.dispatchNotFoundAt === null) {
      this.#ctx.repos.turns.recordDispatchNotFound(turn.messageId, this.#ctx.now());
      return;
    }
    if (
      this.#ctx.now() - currentTurn.dispatchNotFoundAt <
      this.dispatchAbsenceGraceMs()
    ) {
      return;
    }

    // Refresh the baseline immediately before the confirmed-absent re-submit;
    // transcript activity during downtime must not satisfy the recovered turn.
    let messages: ConductorTranscriptMessage[];
    try {
      messages = await this.#ctx.conductor.messages.listAll({
        sessionId: sessionIdSchema.parse(run.conductorSessionId),
      });
      if (this.#ctx.shuttingDown) {
        return;
      }
    } catch (error) {
      console.error(
        `[run-control] baseline refresh deferred for ${turn.messageId}`,
        errorMessage(error),
      );
      return;
    }
    this.#ctx.repos.turns.updateDispatchBaseline(
      turn.messageId,
      highestSessionIndex(messages),
      this.#ctx.now(),
    );
    this.#ctx.repos.turns.resetDispatchNotFound(turn.messageId, this.#ctx.now());

    try {
      await resubmitDispatchingTurn(this.#ctx, run, turn.messageId, turn.body);
    } catch (error) {
      if (this.#ctx.shuttingDown) {
        return;
      }
      failRunVisible(
        this.#ctx,
        run.organizationId,
        run.agentSessionId,
        errorMessage(error),
      );
    }
  }
}
