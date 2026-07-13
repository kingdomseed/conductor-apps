import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CliError, usageError } from "./errors.ts";
import { isRecord } from "./output.ts";
import { isSensitiveContainerKey, isSensitiveKey } from "./redaction.ts";
import type { CliIo, UnknownRecord } from "./types.ts";

const DURATION_PATTERN = /^(\d+)(ms|s|m|h)?$/;
const DURATION_FACTORS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 };
const DRY_RUN_MESSAGE_ID = "00000000-0000-4000-8000-000000000000";

export function resolveMessageId(
  suppliedMessageId: string | undefined,
  dryRun: boolean,
): string {
  return suppliedMessageId ?? (dryRun ? DRY_RUN_MESSAGE_ID : randomUUID());
}

export function parsePositiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw usageError(`${label} must be a positive integer.`);
  }
  return parsed;
}

export function parseNonNegativeInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw usageError(`${label} must be a non-negative integer.`);
  }
  return parsed;
}

export function parseDuration(value: string, label: string): number {
  const match = DURATION_PATTERN.exec(value.trim());
  if (match === null) {
    throw usageError(`${label} must be a positive duration such as 500ms, 2s, or 30m.`);
  }
  const amountText = match[1];
  const unitText = match[2] ?? "ms";
  const amount = amountText === undefined ? Number.NaN : Number(amountText);
  const factor = durationFactor(unitText);
  const milliseconds = amount * factor;
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw usageError(`${label} is outside the supported duration range.`);
  }
  return milliseconds;
}

function durationFactor(unit: string): number {
  if (unit === "ms" || unit === "s" || unit === "m" || unit === "h") {
    return DURATION_FACTORS[unit];
  }
  throw usageError("Unsupported duration unit.");
}

export async function readExclusiveText(
  values: { text?: string; file?: string; stdin?: boolean },
  io: CliIo,
  label: string,
  signal?: AbortSignal,
): Promise<string> {
  const selected = [
    values.text === undefined ? null : "text",
    values.file === undefined ? null : "file",
    values.stdin === true ? "stdin" : null,
  ].filter((value) => value !== null);
  if (selected.length !== 1) {
    throw usageError(`Provide exactly one of --${label}, --file, or --stdin.`);
  }
  const text = await selectedText(values, io, signal);
  if (text.trim().length === 0) {
    throw usageError(`${label} must not be empty.`);
  }
  return text;
}

async function selectedText(
  values: { text?: string; file?: string; stdin?: boolean },
  io: CliIo,
  signal?: AbortSignal,
): Promise<string> {
  if (values.text !== undefined) {
    return values.text;
  }
  if (values.file !== undefined) {
    try {
      return await readFile(values.file, "utf8");
    } catch (error) {
      throw inputReadError("Could not read --file.", "unreadable_input_file", error);
    }
  }
  try {
    return await readStream(io.stdin, signal);
  } catch (error) {
    if (signal?.aborted === true) {
      throw signal.reason;
    }
    throw inputReadError("Could not read stdin.", "unreadable_stdin", error);
  }
}

export async function readStream(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  const onAbort = (): void => {
    void reader.cancel(signal?.reason).catch(() => undefined);
  };
  if (signal?.aborted === true) {
    await reader.cancel(signal.reason);
    throw signal.reason;
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      const chunk = await reader.read();
      if (isAborted(signal)) {
        throw signal.reason;
      }
      if (chunk.done) {
        return chunks.join("") + decoder.decode();
      }
      chunks.push(decoder.decode(chunk.value, { stream: true }));
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

function isAborted(signal: AbortSignal | undefined): signal is AbortSignal {
  return signal?.aborted === true;
}

export async function readEnvironmentFile(
  path: string | undefined,
): Promise<Record<string, string>> {
  if (path === undefined) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw inputReadError("Could not read --env-file.", "invalid_env_file", error);
  }
  if (!isRecord(parsed)) {
    throw usageError("--env-file must contain a JSON object.", "invalid_env_file");
  }
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key.length === 0 || typeof value !== "string") {
      throw usageError(
        "--env-file keys must be non-empty and values must be strings.",
        "invalid_env_file",
      );
    }
    environment[key] = value;
  }
  return environment;
}

function inputReadError(message: string, code: string, cause: unknown): CliError {
  return new CliError(message, {
    kind: "usage",
    code,
    exitCode: 2,
    debugMessage: cause instanceof Error ? cause.message : "unknown input failure",
    cause,
  });
}

export function requireExactlyOne(
  values: Readonly<Record<string, string | undefined>>,
  labels: readonly string[],
): void {
  const count = Object.values(values).filter((value) => value !== undefined).length;
  if (count !== 1) {
    throw usageError(`Provide exactly one of ${labels.join(" or ")}.`);
  }
}

export function redactSecret(value: string): {
  redacted: true;
  length: number;
  sha256: string;
} {
  return {
    redacted: true,
    length: value.length,
    sha256: createHash("sha256").update(value).digest("hex"),
  };
}

export function redactRequest(value: unknown, key = "", redactStrings = false): unknown {
  if (typeof value === "string" && (redactStrings || isSensitiveKey(key))) {
    return redactSecret(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactRequest(item, key, redactStrings));
  }
  if (!isRecord(value)) {
    return value;
  }
  const result: UnknownRecord = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    if (isSensitiveContainerKey(childKey) && isRecord(childValue)) {
      result[childKey] = Object.fromEntries(
        Object.entries(childValue).map(([envKey, envValue]) => [
          envKey,
          typeof envValue === "string" ? redactSecret(envValue) : "[REDACTED]",
        ]),
      );
    } else {
      result[childKey] = redactRequest(
        childValue,
        childKey,
        redactStrings || childKey === "body",
      );
    }
  }
  return result;
}
