import { createHash } from "node:crypto";
import {
  type ApiOperationShape,
  compareOperationCoverage,
  OpenApiOperationShapeError,
  type OperationContractMismatch,
  parseOpenApiOperationShapes,
} from "@conductor-apps/conductor-client";
import { CliError, interruptedError } from "./errors.ts";
import { isRecord } from "./output.ts";
import { apiOperationShapes } from "./registry.ts";

export type OpenApiSummary = {
  title: string;
  version: string;
  sha256: string;
  operationIds: string[];
  operations: ApiOperationShape[];
  coverage: {
    missing: string[];
    extra: string[];
    duplicates: string[];
    mismatches: OperationContractMismatch[];
  };
};

export async function fetchOpenApi(
  baseUrl: string,
  requestTimeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<{ raw: string; summary: OpenApiSummary }> {
  let response: Response;
  let raw: string;
  try {
    const timeoutSignal = AbortSignal.timeout(requestTimeoutMs);
    const throwIfAborted = (): void => {
      if (callerSignal?.aborted === true) {
        throw callerSignal.reason;
      }
      if (timeoutSignal.aborted) {
        throw timeoutSignal.reason;
      }
    };
    response = await fetch(`${baseUrl}/v0/openapi.json`, {
      headers: { Accept: "application/json" },
      signal:
        callerSignal === undefined
          ? timeoutSignal
          : AbortSignal.any([callerSignal, timeoutSignal]),
    });
    throwIfAborted();
    raw = await response.text();
    throwIfAborted();
  } catch (error) {
    if (callerSignal?.aborted === true) {
      throw interruptedError(error);
    }
    throw new CliError("Could not reach the Conductor OpenAPI endpoint.", {
      kind: "network",
      code: "openapi_unreachable",
      exitCode: 8,
      retryable: true,
      cause: error,
    });
  }
  if (!response.ok) {
    throw new CliError(`OpenAPI request failed with HTTP ${response.status}.`, {
      kind: "api",
      code: "openapi_request_failed",
      exitCode: 5,
      status: response.status,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new CliError("The OpenAPI endpoint returned invalid JSON.", {
      kind: "api",
      code: "invalid_openapi_document",
      exitCode: 5,
      cause: error,
    });
  }
  let operations: ApiOperationShape[];
  try {
    operations = parseOpenApiOperationShapes(parsed);
  } catch (error) {
    if (error instanceof OpenApiOperationShapeError) {
      throw invalidOpenApi(error.message);
    }
    throw error;
  }
  return {
    raw,
    summary: {
      title: nestedString(parsed, "info", "title") ?? "Unknown",
      version: nestedString(parsed, "info", "version") ?? "Unknown",
      sha256: createHash("sha256").update(raw).digest("hex"),
      operationIds: operations.map((operation) => operation.operationId),
      operations,
      coverage: compareOperationCoverage(apiOperationShapes(), operations),
    },
  };
}

function nestedString(value: unknown, parent: string, child: string): string | undefined {
  if (!isRecord(value) || !isRecord(value[parent])) {
    return undefined;
  }
  const candidate = value[parent][child];
  return typeof candidate === "string" ? candidate : undefined;
}

function invalidOpenApi(detail: string): CliError {
  return new CliError("The OpenAPI endpoint returned an invalid document.", {
    kind: "api",
    code: "invalid_openapi_document",
    exitCode: 5,
    debugMessage: detail,
  });
}
