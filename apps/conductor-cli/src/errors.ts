import {
  ConductorApiError,
  ConductorConfigurationError,
  ConductorInputError,
  ConductorSchemaError,
} from "@conductor-apps/conductor-client";
import { EXIT_CODES } from "./constants.ts";
import type { ErrorEnvelope, ErrorKind, RecoveryDetails } from "./types.ts";

type CliErrorOptions = {
  kind: ErrorKind;
  code: string;
  exitCode: number;
  status?: number | null;
  retryable?: boolean;
  details?: unknown;
  requestId?: string;
  retryAfterMs?: number;
  debugMessage?: string;
  cause?: unknown;
};

export class CliError extends Error {
  readonly kind: ErrorKind;
  readonly code: string;
  readonly exitCode: number;
  readonly status: number | null;
  readonly retryable: boolean;
  readonly details: unknown | undefined;
  readonly requestId: string | undefined;
  readonly retryAfterMs: number | undefined;
  readonly debugMessage: string | undefined;

  constructor(message: string, options: CliErrorOptions) {
    super(message, { cause: options.cause });
    this.name = "CliError";
    this.kind = options.kind;
    this.code = options.code;
    this.exitCode = options.exitCode;
    this.status = options.status ?? null;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
    this.requestId = options.requestId;
    this.retryAfterMs = options.retryAfterMs;
    this.debugMessage = options.debugMessage;
  }
}

export function usageError(message: string, code = "invalid_input"): CliError {
  return new CliError(message, { kind: "usage", code, exitCode: EXIT_CODES.usage });
}

export function configurationError(
  message: string,
  code: string,
  cause?: unknown,
): CliError {
  return new CliError(message, {
    kind: "configuration",
    code,
    exitCode: EXIT_CODES.configuration,
    ...(cause === undefined ? {} : { cause }),
  });
}

export function timeoutError(message: string): CliError {
  return new CliError(message, {
    kind: "network",
    code: "timeout",
    exitCode: EXIT_CODES.network,
    retryable: true,
  });
}

export function interruptedError(cause?: unknown): CliError {
  return new CliError("Interrupted.", {
    kind: "interrupted",
    code: "interrupted",
    exitCode: EXIT_CODES.interrupted,
    ...(cause === undefined ? {} : { cause }),
  });
}

export function withRecoveryDetails(
  error: unknown,
  recovery: Omit<RecoveryDetails, "recovery" | "remote">,
): CliError {
  const normalized = normalizeError(error);
  const knownStatus =
    recovery.status === undefined ? statusFromDetails(normalized.details) : undefined;
  const details: RecoveryDetails = {
    recovery: true,
    ...recovery,
    ...(knownStatus === undefined ? {} : { status: knownStatus }),
    ...(normalized.details === undefined ? {} : { remote: normalized.details }),
  };
  return new CliError(normalized.message, {
    kind: normalized.kind,
    code: normalized.code,
    exitCode: normalized.exitCode,
    status: normalized.status,
    retryable: normalized.retryable,
    details,
    ...(normalized.requestId === undefined ? {} : { requestId: normalized.requestId }),
    ...(normalized.retryAfterMs === undefined
      ? {}
      : { retryAfterMs: normalized.retryAfterMs }),
    ...(normalized.debugMessage === undefined
      ? {}
      : { debugMessage: normalized.debugMessage }),
    cause: error,
  });
}

function statusFromDetails(details: unknown): string | undefined {
  if (typeof details !== "object" || details === null || Array.isArray(details)) {
    return undefined;
  }
  const status = Reflect.get(details, "status");
  return typeof status === "string" && status.length > 0 ? status : undefined;
}

function statusKind(status: number | null): Pick<CliErrorOptions, "kind" | "exitCode"> {
  if (status === 401 || status === 403) {
    return { kind: "auth", exitCode: EXIT_CODES.auth };
  }
  if (status === 404) {
    return { kind: "not_found", exitCode: EXIT_CODES.notFound };
  }
  if (status === 409) {
    return { kind: "conflict", exitCode: EXIT_CODES.conflict };
  }
  if (status === 429) {
    return { kind: "rate_limit", exitCode: EXIT_CODES.rateLimit };
  }
  return { kind: "api", exitCode: EXIT_CODES.api };
}

export function normalizeError(error: unknown): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (
    error instanceof Error &&
    (error.name === "AbortError" || error.message === "This operation was aborted")
  ) {
    return interruptedError(error);
  }
  if (error instanceof ConductorSchemaError) {
    return new CliError("The Conductor API returned an unexpected response.", {
      kind: "api",
      code: "schema_drift",
      exitCode: EXIT_CODES.api,
      debugMessage: error.message,
      cause: error,
    });
  }
  if (error instanceof ConductorInputError) {
    return new CliError("The command input is invalid.", {
      kind: "usage",
      code: "invalid_input",
      exitCode: EXIT_CODES.usage,
      debugMessage: `operation=${error.operationId} validation=failed`,
      cause: error,
    });
  }
  if (error instanceof ConductorConfigurationError) {
    return new CliError(error.message, {
      kind: "configuration",
      code: "invalid_configuration",
      exitCode: EXIT_CODES.configuration,
      debugMessage: "configuration validation failed",
      cause: error,
    });
  }
  if (error instanceof ConductorApiError) {
    const classification: Pick<CliErrorOptions, "kind" | "exitCode"> =
      error.kind === "http"
        ? statusKind(error.status)
        : { kind: "network", exitCode: EXIT_CODES.network };
    return new CliError(error.userMessage, {
      ...classification,
      code: error.code,
      status: error.status,
      retryable: error.retryable,
      ...(error.details === null ? {} : { details: error.details }),
      ...(error.requestId === null ? {} : { requestId: error.requestId }),
      ...(error.retryAfterMs === null ? {} : { retryAfterMs: error.retryAfterMs }),
      debugMessage: safeApiDiagnostic(error),
      cause: error,
    });
  }
  if (error instanceof Error) {
    return new CliError("An unexpected error occurred.", {
      kind: "internal",
      code: "internal_error",
      exitCode: EXIT_CODES.internal,
      debugMessage: error.message,
      cause: error,
    });
  }
  return new CliError("An unexpected error occurred.", {
    kind: "internal",
    code: "internal_error",
    exitCode: EXIT_CODES.internal,
    cause: error,
  });
}

function safeApiDiagnostic(error: ConductorApiError): string {
  return [
    `operation=${error.operationId}`,
    `status=${error.status ?? "none"}`,
    `code=${error.code}`,
    `retryable=${String(error.retryable)}`,
    ...(error.requestId === null ? [] : [`requestId=${error.requestId}`]),
    ...(error.retryAfterMs === null ? [] : [`retryAfterMs=${error.retryAfterMs}`]),
  ].join(" ");
}

export function errorEnvelope(command: string, error: CliError): ErrorEnvelope {
  const details = error.details === undefined ? {} : { details: error.details };
  const requestId = error.requestId === undefined ? {} : { requestId: error.requestId };
  const retryAfterMs =
    error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs };
  return {
    ok: false,
    error: {
      kind: error.kind,
      code: error.code,
      message: error.message,
      status: error.status,
      retryable: error.retryable,
      ...details,
      ...requestId,
      ...retryAfterMs,
    },
    meta: { command },
  };
}
