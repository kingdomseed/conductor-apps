import type { z } from "zod";
import {
  ConductorApiError,
  ConductorConfigurationError,
  ConductorSchemaError,
} from "./errors.ts";
import type { ConductorOperationId, ConductorPreparedRequest } from "./operations.ts";
import { conductorStructuredErrorSchema } from "./schemas.ts";

const DEFAULT_BASE_URL = "https://api.conductor.build";
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;
const BASE_RETRY_DELAY_MS = 250;
const MAX_RETRY_DELAY_MS = 30_000;

export type ConductorFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type ConductorClientOptions = {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly sessionId?: string;
  readonly requestTimeoutMs?: number;
  /** Cancels in-flight fetches and retry waits. */
  readonly signal?: AbortSignal;
  /** Allows plain HTTP only for loopback test doubles. */
  readonly allowInsecureHttpForTests?: boolean;
  /** Dependency injection for deterministic transport tests. */
  readonly fetch?: ConductorFetch;
  /** Dependency injection for deterministic retry tests. */
  readonly sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  /** Dependency injection for HTTP-date Retry-After tests. */
  readonly now?: () => number;
};

type ExecutableOperation<ResponseSchema extends z.ZodType> = {
  readonly operationId: ConductorOperationId;
  readonly responseSchema: ResponseSchema;
  readonly prepare: (input: unknown) => ConductorPreparedRequest;
};

function isLoopback(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function parseBaseUrl(value: string, allowInsecureHttpForTests: boolean): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConductorConfigurationError("Conductor API URL must be a valid URL.");
  }

  if (
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new ConductorConfigurationError(
      "Conductor API URL must be an origin without credentials, path, query, or hash.",
    );
  }
  if (url.protocol === "https:") {
    return url.origin;
  }
  if (url.protocol === "http:" && allowInsecureHttpForTests && isLoopback(url.hostname)) {
    return url.origin;
  }
  throw new ConductorConfigurationError(
    "Conductor API URL must use HTTPS (plain HTTP is allowed only for explicit loopback tests).",
  );
}

function requireNonEmpty(value: string, label: string): string {
  if (value.length === 0) {
    throw new ConductorConfigurationError(`${label} must not be empty.`);
  }
  return value;
}

function parseTimeout(value: number | undefined): number {
  const timeout = value ?? DEFAULT_REQUEST_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout <= 0) {
    throw new ConductorConfigurationError(
      "Conductor request timeout must be a positive integer in milliseconds.",
    );
  }
  return timeout;
}

function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function retryAfterMilliseconds(value: string | null, now: number): number | null {
  if (value === null) {
    return null;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1_000);
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return null;
  }
  return Math.max(0, timestamp - now);
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function isAbortOrTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function parseJsonText(text: string): unknown {
  if (text.length === 0) {
    return null;
  }
  return JSON.parse(text);
}

async function parseJson(response: Response): Promise<unknown> {
  return parseJsonText(await response.text());
}

async function parseHttpError(
  request: ConductorPreparedRequest,
  response: Response,
  now: number,
  requestSignal?: AbortSignal,
): Promise<ConductorApiError> {
  let candidate: unknown = null;
  try {
    candidate = await parseJson(response);
  } catch {
    if (requestSignal?.aborted === true) {
      throw requestSignal.reason;
    }
    candidate = null;
  }
  const parsed = conductorStructuredErrorSchema.safeParse(candidate);
  const body = parsed.success ? parsed.data : null;
  const retryAfterMs = retryAfterMilliseconds(response.headers.get("retry-after"), now);
  const requestId = response.headers.get("x-conductor-request-id");
  const statusRetryable = isRetryableStatus(response.status);

  return new ConductorApiError({
    kind: "http",
    operationId: request.operationId,
    status: response.status,
    code: body?.code ?? `HTTP_${response.status}`,
    userMessage: body?.userMessage ?? `Request failed with HTTP ${response.status}.`,
    ...(body?.debugMessage !== undefined ? { debugMessage: body.debugMessage } : {}),
    retryable: body?.retryable ?? statusRetryable,
    ...(body?.source !== undefined ? { source: body.source } : {}),
    ...(body?.details !== undefined ? { details: body.details } : {}),
    ...(body?.underlying !== undefined ? { underlying: body.underlying } : {}),
    ...(requestId !== null ? { requestId } : {}),
    ...(retryAfterMs !== null ? { retryAfterMs } : {}),
    ...(body !== null ? { body } : {}),
  });
}

function transportError(
  request: ConductorPreparedRequest,
  error: unknown,
  requestTimeoutMs: number,
): ConductorApiError {
  if (isAbortOrTimeoutError(error)) {
    return new ConductorApiError({
      kind: "timeout",
      operationId: request.operationId,
      status: null,
      code: "REQUEST_TIMEOUT",
      userMessage: `Request timed out after ${requestTimeoutMs}ms.`,
      debugMessage: error instanceof Error ? error.message : "Request timed out.",
      retryable: true,
      source: "network",
      cause: error,
    });
  }
  return new ConductorApiError({
    kind: "network",
    operationId: request.operationId,
    status: null,
    code: "NETWORK_ERROR",
    userMessage: "The Conductor API could not be reached.",
    debugMessage: error instanceof Error ? error.message : "Unknown network failure.",
    retryable: true,
    source: "network",
    cause: error,
  });
}

function mayAutomaticallyRetry(request: ConductorPreparedRequest): boolean {
  return (
    request.retrySafety === "safe" &&
    (request.method === "GET" || request.operationId === "sql.query")
  );
}

function retryDelay(attempt: number): number {
  return Math.min(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
}

export class ConductorTransport {
  readonly baseUrl: string;
  readonly #apiKey: string;
  readonly #sessionId: string | null;
  readonly #requestTimeoutMs: number;
  readonly #signal: AbortSignal | undefined;
  readonly #fetch: ConductorFetch;
  readonly #sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  readonly #now: () => number;

  constructor(options: ConductorClientOptions) {
    this.#apiKey = requireNonEmpty(options.apiKey, "Conductor API key");
    this.baseUrl = parseBaseUrl(
      options.baseUrl ?? DEFAULT_BASE_URL,
      options.allowInsecureHttpForTests ?? false,
    );
    this.#sessionId =
      options.sessionId === undefined
        ? null
        : requireNonEmpty(options.sessionId, "Conductor session ID");
    this.#requestTimeoutMs = parseTimeout(options.requestTimeoutMs);
    this.#signal = options.signal;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#sleep = options.sleep ?? defaultSleep;
    this.#now = options.now ?? Date.now;
  }

  async execute<ResponseSchema extends z.ZodType>(
    operation: ExecutableOperation<ResponseSchema>,
    input: unknown,
  ): Promise<z.output<ResponseSchema>> {
    const request = operation.prepare(input);
    const raw = await this.#requestJson(request);
    const parsed = operation.responseSchema.safeParse(raw);
    if (!parsed.success) {
      throw ConductorSchemaError.fromZod(operation.operationId, parsed.error);
    }
    return parsed.data;
  }

  async #requestJson(request: ConductorPreparedRequest): Promise<unknown> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const timeoutSignal = AbortSignal.timeout(this.#requestTimeoutMs);
      const requestSignal =
        this.#signal === undefined
          ? timeoutSignal
          : AbortSignal.any([this.#signal, timeoutSignal]);
      let response: Response;
      try {
        response = await this.#fetch(`${this.baseUrl}${request.path}`, {
          method: request.method,
          headers: this.#headers(request.body !== undefined),
          ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
          signal: requestSignal,
        });
      } catch (error) {
        if (this.#signal?.aborted === true) {
          throw this.#signal.reason;
        }
        const transportFailure = transportError(request, error, this.#requestTimeoutMs);
        if (mayAutomaticallyRetry(request) && attempt < MAX_ATTEMPTS) {
          await this.#sleep(retryDelay(attempt), this.#signal);
          continue;
        }
        throw transportFailure;
      }

      if (!response.ok) {
        let apiError: ConductorApiError;
        try {
          apiError = await parseHttpError(request, response, this.#now(), requestSignal);
        } catch (error) {
          if (this.#signal?.aborted === true) {
            throw this.#signal.reason;
          }
          if (timeoutSignal.aborted) {
            throw transportError(request, timeoutSignal.reason, this.#requestTimeoutMs);
          }
          throw error;
        }
        if (
          mayAutomaticallyRetry(request) &&
          isRetryableStatus(response.status) &&
          apiError.retryable &&
          attempt < MAX_ATTEMPTS
        ) {
          await this.#sleep(
            Math.min(apiError.retryAfterMs ?? retryDelay(attempt), MAX_RETRY_DELAY_MS),
            this.#signal,
          );
          continue;
        }
        throw apiError;
      }

      let responseText: string;
      try {
        responseText = await response.text();
      } catch (error) {
        if (this.#signal?.aborted === true) {
          throw this.#signal.reason;
        }
        if (timeoutSignal.aborted) {
          throw transportError(request, timeoutSignal.reason, this.#requestTimeoutMs);
        }
        const transportFailure = transportError(request, error, this.#requestTimeoutMs);
        if (mayAutomaticallyRetry(request) && attempt < MAX_ATTEMPTS) {
          await this.#sleep(retryDelay(attempt), this.#signal);
          continue;
        }
        throw transportFailure;
      }

      try {
        return parseJsonText(responseText);
      } catch {
        throw new ConductorSchemaError(request.operationId, [
          "(root): response body is not valid JSON",
        ]);
      }
    }

    throw new Error("Unreachable retry state.");
  }

  #headers(hasBody: boolean): Headers {
    const headers = new Headers({
      Accept: "application/json",
      Authorization: `Bearer ${this.#apiKey}`,
    });
    if (hasBody) {
      headers.set("Content-Type", "application/json");
    }
    if (this.#sessionId !== null) {
      headers.set("X-Conductor-Session-Id", this.#sessionId);
    }
    return headers;
  }
}
