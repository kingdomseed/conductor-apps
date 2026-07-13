import {
  analyzeTranscriptCompletion,
  type ConductorSessionStatus,
  type ConductorTranscriptMessage,
  type ConductorWorkspaceStatus,
  highestSessionIndex,
} from "@conductor-apps/conductor-client";
import type { CloudClient } from "./cloud.ts";
import {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_WAIT_TIMEOUT_MS,
  MAX_ALL_ITEMS,
} from "./constants.ts";
import { CliError, interruptedError, timeoutError } from "./errors.ts";
import { isRecord } from "./output.ts";
import { listWithAll } from "./pagination.ts";
import type { CliIo } from "./types.ts";

export type PollOptions = {
  timeoutMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
  clientForTimeout?: (timeoutMs: number) => CloudClient;
};

type TranscriptBaseline = { sessionIndex: number; after?: string };

export async function waitForWorkspace(
  client: CloudClient,
  workspaceId: string,
  io: CliIo,
  options: PollOptions,
): Promise<ConductorWorkspaceStatus> {
  return pollUntil(io, options, async (remainingMs) => {
    const status = await pollClient(client, options, remainingMs()).workspaces.status({
      workspaceId,
    });
    const value = status.status;
    if (value === "ready") {
      return { done: true, value: status };
    }
    if (value === "archived" || value === "deleted") {
      throw remoteTerminalError("Workspace", value, status);
    }
    if (status.errorMessage != null) {
      throw remoteTerminalError("Workspace", value, status);
    }
    return { done: false };
  });
}

export async function waitForSession(
  client: CloudClient,
  sessionId: string,
  io: CliIo,
  options: PollOptions,
): Promise<ConductorSessionStatus> {
  return pollUntil(io, options, async (remainingMs) => {
    const status = await pollClient(client, options, remainingMs()).sessions.status({
      sessionId,
    });
    const value = status.status;
    if (value === "idle") {
      return { done: true, value: status };
    }
    if (value === "error") {
      throw remoteTerminalError("Session", value, status);
    }
    return { done: false };
  });
}

export async function transcriptBaseline(
  client: CloudClient,
  sessionId: string,
): Promise<TranscriptBaseline> {
  const result = await listWithAll({ all: true }, (page) =>
    client.messages.list({ sessionId, ...page }),
  );
  const sessionIndex = highestSessionIndex(result.data);
  const after = result.data.findLast(
    (message) => message.sessionIndex === sessionIndex,
  )?.id;
  return { sessionIndex, ...(after === undefined ? {} : { after }) };
}

export async function waitForFinalAnswer(
  client: CloudClient,
  sessionId: string,
  baseline: TranscriptBaseline,
  messageId: string,
  io: CliIo,
  options: PollOptions,
): Promise<{
  text: string;
  sessionIndex: number;
  messages: ConductorTranscriptMessage[];
}> {
  let after = baseline.after;
  const messages: ConductorTranscriptMessage[] = [];
  return pollUntil(io, options, async (remainingMs) => {
    after = await drainTranscriptPages({
      client,
      sessionId,
      after,
      messages,
      options,
      remainingMs,
    });
    const sentIndex = correlatedMessageIndex(messages, messageId);
    if (sentIndex === undefined) {
      const session = await pollClient(client, options, remainingMs()).sessions.status({
        sessionId,
      });
      if (session.status === "error") {
        throw remoteTerminalError("Session", "error", session);
      }
      return { done: false };
    }
    const completion = analyzeTranscriptCompletion(messages, sentIndex);
    const correlationCeiling =
      completion.kind === "final-answer"
        ? completion.sessionIndex
        : Number.POSITIVE_INFINITY;
    if (
      messages.some(
        (message) =>
          isUserTurn(message) &&
          userTurnMessageId(message) !== messageId &&
          message.sessionIndex > sentIndex &&
          message.sessionIndex <= correlationCeiling,
      )
    ) {
      throw ambiguousCorrelation("another user turn followed the sent message");
    }
    if (completion.kind === "final-answer") {
      return {
        done: true,
        value: {
          text: completion.text,
          sessionIndex: completion.sessionIndex,
          messages,
        },
      };
    }
    if (completion.kind === "unrecognized-agent-shape") {
      throw new CliError(
        "The Conductor API returned an unrecognized agent transcript event.",
        {
          kind: "api",
          code: "schema_drift",
          exitCode: 5,
          debugMessage: `sessionIndex=${completion.sessionIndex}`,
        },
      );
    }
    const session = await pollClient(client, options, remainingMs()).sessions.status({
      sessionId,
    });
    if (session.status === "error") {
      throw remoteTerminalError("Session", "error", session);
    }
    return { done: false };
  });
}

async function drainTranscriptPages(input: {
  client: CloudClient;
  sessionId: string;
  after: string | undefined;
  messages: ConductorTranscriptMessage[];
  options: PollOptions;
  remainingMs: () => number;
}): Promise<string | undefined> {
  let cursor = input.after;
  while (input.messages.length < MAX_ALL_ITEMS) {
    const remainingCapacity = MAX_ALL_ITEMS - input.messages.length;
    const limit = Math.min(100, remainingCapacity);
    const response = await pollClient(
      input.client,
      input.options,
      input.remainingMs(),
    ).messages.list({
      sessionId: input.sessionId,
      limit,
      ...(cursor === undefined ? {} : { after: cursor }),
    });
    if (response.data.length > remainingCapacity) {
      throw transcriptPaginationLimitExceeded();
    }
    input.messages.push(...response.data);
    const lastId = response.data.at(-1)?.id;
    if (lastId !== undefined) {
      cursor = lastId;
    }
    if (!response.hasMore) {
      return cursor;
    }
    if (lastId === undefined) {
      throw invalidTranscriptPage("received an empty page with hasMore=true");
    }
  }
  throw transcriptPaginationLimitExceeded();
}

function transcriptPaginationLimitExceeded(): CliError {
  return new CliError(
    `Transcript polling exceeded the safety bound of ${MAX_ALL_ITEMS} items.`,
    {
      kind: "api",
      code: "pagination_limit_exceeded",
      exitCode: 5,
    },
  );
}

function invalidTranscriptPage(debugMessage: string): CliError {
  return new CliError("The Conductor API returned an invalid pagination response.", {
    kind: "api",
    code: "schema_drift",
    exitCode: 5,
    debugMessage,
  });
}

function correlatedMessageIndex(
  messages: readonly ConductorTranscriptMessage[],
  messageId: string,
): number | undefined {
  const matches = messages.filter((message) => userTurnMessageId(message) === messageId);
  if (matches.length === 0) {
    return undefined;
  }
  if (matches.length !== 1) {
    throw ambiguousCorrelation("the sent message ID was not a unique user turn");
  }
  return matches.at(0)?.sessionIndex;
}

function isUserTurn(message: ConductorTranscriptMessage): boolean {
  return message.type === "user" || message.type === "userMessage";
}

function userTurnMessageId(message: ConductorTranscriptMessage): string | undefined {
  if (message.type === "user") {
    return message.id;
  }
  if (message.type !== "userMessage" || !isRecord(message.content)) {
    return undefined;
  }
  const nestedId = message.content.id;
  return typeof nestedId === "string" && nestedId.length > 0 ? nestedId : undefined;
}

function ambiguousCorrelation(debugMessage: string): CliError {
  return new CliError("Could not correlate the final answer to the sent message.", {
    kind: "api",
    code: "ambiguous_message_correlation",
    exitCode: 5,
    debugMessage,
  });
}

async function pollUntil<T>(
  io: CliIo,
  options: PollOptions,
  check: (
    remainingMs: () => number,
  ) => Promise<{ done: true; value: T } | { done: false }>,
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const deadline = io.now() + timeoutMs;
  const remainingMs = (): number => {
    const remaining = deadline - io.now();
    if (remaining <= 0) {
      throw timeoutError(`Timed out after ${timeoutMs}ms.`);
    }
    return remaining;
  };
  while (io.now() <= deadline) {
    if (options.signal?.aborted === true) {
      throw interruptedError();
    }
    if (deadline - io.now() <= 0) {
      break;
    }
    let result: { done: true; value: T } | { done: false };
    try {
      result = await check(remainingMs);
    } catch (error) {
      if (isAborted(options.signal)) {
        throw interruptedError(error);
      }
      if (io.now() >= deadline || isTimeoutAbort(error)) {
        throw timeoutError(`Timed out after ${timeoutMs}ms.`);
      }
      throw error;
    }
    if (result.done) {
      return result.value;
    }
    const remaining = deadline - io.now();
    if (remaining <= 0) {
      break;
    }
    await io.sleep(Math.min(intervalMs, remaining), options.signal);
  }
  throw timeoutError(`Timed out after ${timeoutMs}ms.`);
}

function pollClient(
  client: CloudClient,
  options: PollOptions,
  remainingMs: number,
): CloudClient {
  return options.clientForTimeout?.(remainingMs) ?? client;
}

function isTimeoutAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "TimeoutError";
}

function isAborted(signal: AbortSignal | undefined): signal is AbortSignal {
  return signal?.aborted === true;
}

function remoteTerminalError(label: string, status: string, details: unknown): CliError {
  return new CliError(`${label} entered terminal status ${status}.`, {
    kind: "api",
    code: `${label.toLowerCase()}_terminal_status`,
    exitCode: 5,
    details,
  });
}
