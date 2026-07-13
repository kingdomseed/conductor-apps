import {
  ConductorApiError,
  ConductorSchemaError,
  highestSessionIndex,
  sessionIdSchema,
} from "@conductor-apps/conductor-client";
import type { Run } from "../domain/types.ts";
import { isTerminalPhase } from "./owner.ts";
import type { AppContext } from "./types.ts";
import { errorMessage } from "./writeback.ts";

type RunKey = { organizationId: string; agentSessionId: string };

const inflightTurnDispatches = new WeakMap<AppContext, Map<string, Promise<void>>>();
const inflightMessagePosts = new WeakMap<AppContext, Map<string, Promise<unknown>>>();

function runKeyString(runKey: RunKey): string {
  return `${runKey.organizationId}\0${runKey.agentSessionId}`;
}

function serializeTurnDispatch(
  ctx: AppContext,
  runKey: RunKey,
  operation: () => Promise<void>,
): Promise<void> {
  let inflight = inflightTurnDispatches.get(ctx);
  if (inflight === undefined) {
    inflight = new Map();
    inflightTurnDispatches.set(ctx, inflight);
  }
  const key = runKeyString(runKey);
  const existing = inflight.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const task = operation().finally(() => {
    inflight?.delete(key);
  });
  inflight.set(key, task);
  return task;
}

export function hasInflightMessagePost(ctx: AppContext, runKey: RunKey): boolean {
  return inflightMessagePosts.get(ctx)?.has(runKeyString(runKey)) ?? false;
}

export function drainInflightTurnDispatches(
  ctx: AppContext,
): Promise<PromiseSettledResult<void>[]> {
  const inflight = inflightTurnDispatches.get(ctx);
  if (inflight === undefined || inflight.size === 0) {
    return Promise.resolve([]);
  }
  return Promise.allSettled([...inflight.values()]);
}

function isIndeterminateMessageCreateError(error: unknown): boolean {
  if (error instanceof ConductorSchemaError) {
    return true;
  }
  if (error instanceof ConductorApiError) {
    return error.status === null || error.status === 429 || error.status >= 500;
  }
  return error instanceof TypeError;
}

function markTurnAccepted(ctx: AppContext, runKey: RunKey, messageId: string): void {
  const now = ctx.now();
  ctx.db.transaction(() => {
    const marked = ctx.repos.turns.markSent({
      ...runKey,
      messageId,
      now,
    });
    if (marked.kind === "aborted") {
      return;
    }
    const currentRun = ctx.repos.runs.getRun(
      runKey.organizationId,
      runKey.agentSessionId,
    );
    if (
      currentRun !== null &&
      (currentRun.phase === "ready" || currentRun.phase === "complete")
    ) {
      ctx.repos.runs.advanceRunPhase(
        runKey.organizationId,
        runKey.agentSessionId,
        "turn_active",
        now,
      );
    }
  })();
}

async function postDispatchingTurn(
  ctx: AppContext,
  runKey: RunKey,
  sessionId: string,
  messageId: string,
  body: string,
): Promise<void> {
  const currentRun = ctx.repos.runs.getRun(runKey.organizationId, runKey.agentSessionId);
  const turn = ctx.repos.turns.getByMessageId(messageId);
  if (
    ctx.shuttingDown ||
    currentRun === null ||
    isTerminalPhase(currentRun.phase) ||
    turn?.status !== "dispatching"
  ) {
    return;
  }

  let message: Awaited<ReturnType<typeof ctx.conductor.messages.create>>;
  let posts = inflightMessagePosts.get(ctx);
  if (posts === undefined) {
    posts = new Map();
    inflightMessagePosts.set(ctx, posts);
  }
  const key = runKeyString(runKey);
  const request = ctx.conductor.messages.create({
    sessionId: sessionIdSchema.parse(sessionId),
    messageId,
    message: body,
  });
  posts.set(key, request);
  try {
    message = await request;
  } catch (error) {
    if (isIndeterminateMessageCreateError(error)) {
      console.error(
        `[turn-dispatch] message ${messageId} is indeterminate; retaining for reconciliation`,
        errorMessage(error),
      );
      return;
    }
    throw error;
  } finally {
    posts.delete(key);
  }
  if (ctx.shuttingDown) {
    // The preallocated id remains dispatching and will reconcile on boot.
    return;
  }
  if (message.messageId !== messageId) {
    throw new Error("Conductor returned a different message id than preallocated.");
  }
  markTurnAccepted(ctx, runKey, messageId);
}

async function sendTurnPromptExclusive(
  ctx: AppContext,
  run: Run,
  sessionId: string,
  messageId: string,
  body: string,
): Promise<void> {
  const marked = ctx.repos.turns.markDispatching({
    organizationId: run.organizationId,
    agentSessionId: run.agentSessionId,
    messageId,
    // A POST never starts until the real baseline replaces this sentinel.
    baselineSessionIndex: -1,
    now: ctx.now(),
  });
  if (marked.kind === "aborted") {
    return;
  }
  const messages = await ctx.conductor.messages.listAll({
    sessionId: sessionIdSchema.parse(sessionId),
  });
  if (ctx.shuttingDown) {
    return;
  }
  ctx.repos.turns.updateDispatchBaseline(
    messageId,
    highestSessionIndex(messages),
    ctx.now(),
  );
  await postDispatchingTurn(
    ctx,
    { organizationId: run.organizationId, agentSessionId: run.agentSessionId },
    sessionId,
    messageId,
    body,
  );
}

export function sendTurnPrompt(
  ctx: AppContext,
  run: Run,
  sessionId: string,
  messageId: string,
  body: string,
): Promise<void> {
  return serializeTurnDispatch(
    ctx,
    { organizationId: run.organizationId, agentSessionId: run.agentSessionId },
    () => sendTurnPromptExclusive(ctx, run, sessionId, messageId, body),
  );
}

/** Re-submit only after the control worker has confirmed the id is absent. */
export function resubmitDispatchingTurn(
  ctx: AppContext,
  run: Run,
  messageId: string,
  body: string,
): Promise<void> {
  const sessionId = run.conductorSessionId;
  if (sessionId === null) {
    return Promise.resolve();
  }
  return serializeTurnDispatch(ctx, run, () =>
    postDispatchingTurn(ctx, run, sessionId, messageId, body),
  );
}

export function acceptReconciledTurn(ctx: AppContext, run: Run, messageId: string): void {
  markTurnAccepted(ctx, run, messageId);
}
