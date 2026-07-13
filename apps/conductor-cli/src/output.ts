import { stripVTControlCharacters } from "node:util";
import { type CliError, errorEnvelope } from "./errors.ts";
import { isSensitiveContainerKey, isSensitiveKey } from "./redaction.ts";
import type { CliIo, CommandExecution, ErrorEnvelope, SuccessEnvelope } from "./types.ts";

export function stableJson(value: unknown, pretty = false): string {
  return `${JSON.stringify(sortJson(value), null, pretty ? 2 : undefined)}\n`;
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJson);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    sorted[key] = sortJson(Reflect.get(value, key));
  }
  return sorted;
}

export function writeSuccess(io: CliIo, result: CommandExecution, json: boolean): void {
  if (!json) {
    io.stdout(ensureTrailingNewline(terminalText(result.human, true)));
    return;
  }
  const envelope: SuccessEnvelope = {
    ok: true,
    data: result.data,
    meta: { command: result.command },
  };
  io.stdout(stableJson(envelope));
}

export function writeError(
  io: CliIo,
  command: string,
  error: CliError,
  json: boolean,
  debug: boolean,
): void {
  const envelope = redactErrorEnvelope(errorEnvelope(command, error));
  if (json) {
    io.stdout(stableJson(envelope));
  } else {
    io.stderr(`Error: ${terminalDiagnostic(error.message)}\n`);
    const recovery = recoverySummary(error.details);
    if (recovery !== undefined) {
      io.stderr(`Recovery: ${terminalDiagnostic(recovery)}\n`);
    }
  }
  if (debug && error.debugMessage !== undefined) {
    io.stderr(`Debug: ${terminalDiagnostic(error.debugMessage)}\n`);
  }
}

function redactErrorEnvelope(envelope: ErrorEnvelope): ErrorEnvelope {
  return {
    ...envelope,
    error: {
      ...envelope.error,
      message: redactDiagnostic(envelope.error.message),
      ...(envelope.error.details === undefined
        ? {}
        : { details: redactStructuredValue(envelope.error.details) }),
    },
  };
}

function redactStructuredValue(value: unknown, key = ""): unknown {
  if (isSensitiveKey(key)) {
    return "[REDACTED]";
  }
  if (isSensitiveContainerKey(key)) {
    return redactSensitiveContainer(value);
  }
  if (typeof value === "string") {
    return redactDiagnostic(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactStructuredValue(item, key));
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([childKey, child]) => [
      childKey,
      redactStructuredValue(child, childKey),
    ]),
  );
}

function redactSensitiveContainer(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactSensitiveContainer);
  }
  if (!isRecord(value)) {
    return "[REDACTED]";
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, redactSensitiveContainer(child)]),
  );
}

function recoverySummary(details: unknown): string | undefined {
  if (
    typeof details !== "object" ||
    details === null ||
    Array.isArray(details) ||
    Reflect.get(details, "recovery") !== true
  ) {
    return undefined;
  }
  const fields = [
    "stage",
    "workspaceId",
    "sessionId",
    "messageId",
    "deepLink",
    "status",
    "messageStatus",
  ];
  const values: string[] = [];
  for (const field of fields) {
    const value = Reflect.get(details, field);
    if (typeof value === "string" && value.length > 0) {
      values.push(`${field}=${value}`);
    }
  }
  return values.length === 0 ? undefined : values.join(" ");
}

export function renderValue(value: unknown): string {
  if (typeof value === "string") {
    return terminalText(value, false);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null || value === undefined) {
    return "-";
  }
  return stableJson(value, true).trimEnd();
}

export function renderFields(value: unknown, preferredFields: readonly string[]): string {
  if (!isRecord(value)) {
    return renderValue(value);
  }
  const fields = preferredFields.filter((field) => Reflect.has(value, field));
  if (fields.length === 0) {
    return renderValue(value);
  }
  return fields.map((field) => `${field}: ${renderValue(value[field])}`).join("\n");
}

export function renderList(value: unknown, fields: readonly string[]): string {
  const items = listData(value);
  if (items.length === 0) {
    return "No results.";
  }
  return items
    .map((item, index) => {
      const rendered = renderFields(item, fields)
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n");
      return `${index + 1}.\n${rendered}`;
    })
    .join("\n");
}

export function listData(value: unknown): unknown[] {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    return [];
  }
  return value.data;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ensureTrailingNewline(value: string): string {
  return value.endsWith("\n") ? value : `${value}\n`;
}

function terminalDiagnostic(value: string): string {
  return terminalText(redactDiagnostic(stripVTControlCharacters(value)), false);
}

function terminalText(value: string, preserveLineFeeds: boolean): string {
  let safe = "";
  for (const character of stripVTControlCharacters(value)) {
    const code = character.charCodeAt(0);
    const isControl = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    safe +=
      !isControl || (preserveLineFeeds && character === "\n")
        ? character
        : `\\u${code.toString(16).padStart(4, "0")}`;
  }
  return safe;
}

export function redactDiagnostic(value: string): string {
  return value
    .replace(/(Authorization\s*[:=]\s*Conductor\s+)[^\s"'&]+/gi, "$1[REDACTED]")
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
    .replace(/sk_[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/([?&](?:apiKey|sig)=)[^&#\s"']*/gi, "$1[REDACTED]");
}
