import {
  analyzeTranscriptCompletion,
  sessionIdSchema,
} from "@conductor-apps/conductor-client";
import type { Run, Turn } from "../domain/types.ts";
import { isRetryableConductorReadError } from "./conductor-errors.ts";
import { dispatchPendingTurn, routingUrlForRun } from "./provision.ts";
import type { AppContext } from "./types.ts";
import {
  enqueueResponse,
  errorMessage,
  failRunVisible,
  responseActivityId,
  terminalResponseBody,
} from "./writeback.ts";

export type SessionPollerOptions = {
  ctx: AppContext;
  pollIntervalMs?: number;
};

/**
 * Polls Conductor session status for every `turn_active` run. Completes a turn
 * only when transcript evidence shows a final agent answer after the baseline
 * (SPEC §6.6). Unrecognized shapes fail loud.
 */
export class SessionPoller {
  readonly #ctx: AppContext;
  readonly #pollIntervalMs: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running = false;
  #tickPromise: Promise<void> | null = null;
  /** Per-turn backoff: messageId → next eligible poll time. */
  readonly #nextPollAt = new Map<string, number>();
  readonly #backoffMs = new Map<string, number>();
  constructor(options: SessionPollerOptions) {
    this.#ctx = options.ctx;
    this.#pollIntervalMs =
      options.pollIntervalMs ?? options.ctx.config.conductorSessionPollMs;
  }

  start(): void {
    if (this.#timer !== null) {
      return;
    }
    this.#running = true;
    void this.safeTick();
    this.#timer = setInterval(() => {
      void this.safeTick();
    }, this.#pollIntervalMs);
  }

  stop(): void {
    this.#running = false;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  /** Await the in-flight tick (if any). Used by shutdown drain. */
  drain(): Promise<void> {
    return this.#tickPromise ?? Promise.resolve();
  }

  get isRunning(): boolean {
    return this.#running;
  }

  async tick(): Promise<void> {
    if (this.#ctx.shuttingDown) {
      return;
    }
    const activeRuns = this.#ctx.repos.runs.listRunsByPhase("turn_active");
    for (const run of activeRuns) {
      const turn = this.#ctx.repos.turns.getActiveTurn(
        run.organizationId,
        run.agentSessionId,
      );
      if (turn === null) {
        continue;
      }
      const nextAt = this.#nextPollAt.get(turn.messageId) ?? 0;
      if (this.#ctx.now() < nextAt) {
        continue;
      }
      await this.pollTurn(run, turn);
    }
  }

  private async safeTick(): Promise<void> {
    if (this.#tickPromise !== null) {
      return;
    }
    this.#tickPromise = (async () => {
      try {
        await this.tick();
      } catch (error) {
        console.error("[session-poller]", error);
      }
    })().finally(() => {
      this.#tickPromise = null;
    });
    await this.#tickPromise;
  }

  private scheduleBackoff(messageId: string): void {
    const previous = this.#backoffMs.get(messageId) ?? this.#pollIntervalMs;
    const next = Math.min(previous * 2, 60_000);
    this.#backoffMs.set(messageId, next);
    this.#nextPollAt.set(messageId, this.#ctx.now() + previous);
  }

  private clearBackoff(messageId: string): void {
    this.#backoffMs.delete(messageId);
    this.#nextPollAt.delete(messageId);
  }

  private async pollTurn(run: Run, turn: Turn): Promise<void> {
    if (run.conductorSessionId === null || run.workspaceId === null) {
      failRunVisible(
        this.#ctx,
        run.organizationId,
        run.agentSessionId,
        "Active turn is missing Conductor target binding.",
      );
      this.clearBackoff(turn.messageId);
      return;
    }

    if (turn.baselineSessionIndex === null || turn.sentAt === null) {
      failRunVisible(
        this.#ctx,
        run.organizationId,
        run.agentSessionId,
        "Active turn is missing baseline session index.",
      );
      this.clearBackoff(turn.messageId);
      return;
    }

    const timeoutMs = this.#ctx.config.conductorSessionTimeoutMs;
    if (this.#ctx.now() - turn.sentAt > timeoutMs) {
      failRunVisible(
        this.#ctx,
        run.organizationId,
        run.agentSessionId,
        "Timed out waiting for the Conductor session to finish.",
      );
      this.clearBackoff(turn.messageId);
      return;
    }

    try {
      const status = await this.#ctx.conductor.sessions.status({
        sessionId: sessionIdSchema.parse(run.conductorSessionId),
      });
      if (this.#ctx.shuttingDown) {
        return;
      }
      if (
        status.workspaceId !== run.workspaceId ||
        status.sessionId !== run.conductorSessionId
      ) {
        throw new Error("Conductor returned status for a different session.");
      }

      switch (status.status) {
        case "error": {
          failRunVisible(
            this.#ctx,
            run.organizationId,
            run.agentSessionId,
            status.lastError ?? status.errorMessage ?? "Conductor session failed.",
          );
          this.clearBackoff(turn.messageId);
          return;
        }
        case "working": {
          this.scheduleBackoff(turn.messageId);
          return;
        }
        case "idle": {
          await this.handleIdle(run, turn);
          return;
        }
        default: {
          const _exhaustive: never = status.status;
          throw new Error(`Unhandled session status: ${_exhaustive}`);
        }
      }
    } catch (error) {
      if (this.#ctx.shuttingDown) {
        return;
      }
      if (!isRetryableConductorReadError(error)) {
        failRunVisible(
          this.#ctx,
          run.organizationId,
          run.agentSessionId,
          errorMessage(error),
        );
        this.clearBackoff(turn.messageId);
        return;
      }
      console.error(
        `[session-poller] poll error for ${turn.messageId}:`,
        errorMessage(error),
      );
      this.scheduleBackoff(turn.messageId);
    }
  }

  private async handleIdle(run: Run, turn: Turn): Promise<void> {
    if (
      this.#ctx.shuttingDown ||
      run.conductorSessionId === null ||
      turn.baselineSessionIndex === null
    ) {
      return;
    }

    const messages = await this.#ctx.conductor.messages.listAll({
      sessionId: sessionIdSchema.parse(run.conductorSessionId),
    });
    if (this.#ctx.shuttingDown) {
      return;
    }

    const completion = analyzeTranscriptCompletion(messages, turn.baselineSessionIndex);
    if (completion.kind === "unrecognized-agent-shape") {
      failRunVisible(
        this.#ctx,
        run.organizationId,
        run.agentSessionId,
        "Conductor transcript shape is unrecognized (agent content envelope drifted). Failing loud rather than hanging until timeout.",
      );
      this.clearBackoff(turn.messageId);
      return;
    }

    if (completion.kind === "pending") {
      // idle without final answer is not success — keep polling (SPEC §6.6).
      this.scheduleBackoff(turn.messageId);
      return;
    }

    const routingUrl = routingUrlForRun(this.#ctx, run);
    const body = terminalResponseBody(completion.text, routingUrl);
    const activityId = responseActivityId(turn.messageId);
    const now = this.#ctx.now();

    // Re-check turn status inside the transaction so an owner stop/failure
    // during the async transcript read cannot produce a late final answer (F6).
    let completed = false;
    this.#ctx.db.transaction(() => {
      const current = this.#ctx.repos.turns.getActiveTurn(
        run.organizationId,
        run.agentSessionId,
      );
      if (current === null || current.messageId !== turn.messageId) {
        return;
      }
      if (current.status !== "sent") {
        return;
      }
      enqueueResponse(
        this.#ctx,
        run.organizationId,
        run.agentSessionId,
        body,
        activityId,
      );
      this.#ctx.repos.turns.markResponded({
        organizationId: run.organizationId,
        agentSessionId: run.agentSessionId,
        messageId: turn.messageId,
        responseActivityId: activityId,
        now,
      });
      this.#ctx.repos.runs.advanceRunPhase(
        run.organizationId,
        run.agentSessionId,
        "complete",
        now,
      );
      completed = true;
    })();

    if (!completed) {
      this.clearBackoff(turn.messageId);
      return;
    }
    this.clearBackoff(turn.messageId);

    // Dispatch any queued owner follow-up (SPEC §8.1).
    void dispatchPendingTurn(this.#ctx, run.organizationId, run.agentSessionId).catch(
      (error: unknown) => {
        if (this.#ctx.shuttingDown) {
          return;
        }
        failRunVisible(
          this.#ctx,
          run.organizationId,
          run.agentSessionId,
          errorMessage(error),
        );
      },
    );
  }
}
