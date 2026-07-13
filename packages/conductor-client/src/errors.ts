import type { ZodError } from "zod";
import type { ConductorOperationId } from "./operations.ts";
import type { ConductorErrorSource, ConductorStructuredError } from "./schemas.ts";

export type ConductorApiErrorKind = "http" | "network" | "timeout";

export type ConductorApiErrorOptions = {
  readonly kind: ConductorApiErrorKind;
  readonly operationId: ConductorOperationId;
  readonly status: number | null;
  readonly code: string;
  readonly userMessage: string;
  readonly debugMessage?: string;
  readonly retryable: boolean;
  readonly source?: ConductorErrorSource;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
  readonly underlying?: readonly ConductorStructuredError[];
  readonly requestId?: string;
  readonly retryAfterMs?: number;
  readonly body?: ConductorStructuredError;
  readonly cause?: unknown;
};

export class ConductorApiError extends Error {
  readonly kind: ConductorApiErrorKind;
  readonly operationId: ConductorOperationId;
  readonly status: number | null;
  readonly code: string;
  readonly userMessage: string;
  readonly debugMessage: string | null;
  readonly retryable: boolean;
  readonly source: ConductorErrorSource | null;
  readonly details: Readonly<Record<string, string | number | boolean | null>> | null;
  readonly underlying: readonly ConductorStructuredError[];
  readonly requestId: string | null;
  readonly retryAfterMs: number | null;
  readonly body: ConductorStructuredError | null;

  constructor(options: ConductorApiErrorOptions) {
    super(`${options.operationId}: ${options.userMessage}`, {
      ...(options.cause !== undefined ? { cause: options.cause } : {}),
    });
    this.name = "ConductorApiError";
    this.kind = options.kind;
    this.operationId = options.operationId;
    this.status = options.status;
    this.code = options.code;
    this.userMessage = options.userMessage;
    this.debugMessage = options.debugMessage ?? null;
    this.retryable = options.retryable;
    this.source = options.source ?? null;
    this.details = options.details ?? null;
    this.underlying = options.underlying ?? [];
    this.requestId = options.requestId ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.body = options.body ?? null;
  }
}

function summarizeZodError(error: ZodError): readonly string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

export class ConductorInputError extends Error {
  readonly operationId: ConductorOperationId;
  readonly issues: readonly string[];

  constructor(operationId: ConductorOperationId, issues: readonly string[]) {
    super(`${operationId} input failed validation: ${issues.join("; ")}`);
    this.name = "ConductorInputError";
    this.operationId = operationId;
    this.issues = issues;
  }

  static fromZod(
    operationId: ConductorOperationId,
    error: ZodError,
  ): ConductorInputError {
    return new ConductorInputError(operationId, summarizeZodError(error));
  }
}

export class ConductorSchemaError extends Error {
  readonly operationId: ConductorOperationId;
  readonly issues: readonly string[];

  constructor(operationId: ConductorOperationId, issues: readonly string[]) {
    super(`${operationId} response failed schema validation: ${issues.join("; ")}`);
    this.name = "ConductorSchemaError";
    this.operationId = operationId;
    this.issues = issues;
  }

  static fromZod(
    operationId: ConductorOperationId,
    error: ZodError,
  ): ConductorSchemaError {
    return new ConductorSchemaError(operationId, summarizeZodError(error));
  }
}

export class ConductorConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConductorConfigurationError";
  }
}
