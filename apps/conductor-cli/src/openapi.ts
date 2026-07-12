import { createHash } from "node:crypto";
import { CliError, interruptedError } from "./errors.ts";
import { isRecord } from "./output.ts";
import {
  type ApiOperationShape,
  compareOperationCoverage,
  type OperationContractMismatch,
} from "./registry.ts";

const HTTP_METHODS = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
  "TRACE",
]);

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
    response = await fetch(`${baseUrl}/v0/openapi.json`, {
      headers: { Accept: "application/json" },
      signal:
        callerSignal === undefined
          ? timeoutSignal
          : AbortSignal.any([callerSignal, timeoutSignal]),
    });
    raw = await response.text();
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
  const operations = extractOperations(parsed);
  return {
    raw,
    summary: {
      title: nestedString(parsed, "info", "title") ?? "Unknown",
      version: nestedString(parsed, "info", "version") ?? "Unknown",
      sha256: createHash("sha256").update(raw).digest("hex"),
      operationIds: operations.map((operation) => operation.operationId),
      operations,
      coverage: compareOperationCoverage(operations),
    },
  };
}

function extractOperations(document: unknown): ApiOperationShape[] {
  if (!isRecord(document) || !isRecord(document.paths)) {
    throw invalidOpenApi("missing paths object");
  }
  const operations: ApiOperationShape[] = [];
  for (const [path, pathItem] of Object.entries(document.paths)) {
    if (!isRecord(pathItem)) {
      continue;
    }
    for (const [methodName, operation] of Object.entries(pathItem)) {
      const method = methodName.toUpperCase();
      if (
        HTTP_METHODS.has(method) &&
        isRecord(operation) &&
        typeof operation.operationId === "string"
      ) {
        operations.push({ operationId: operation.operationId, method, path });
      }
    }
  }
  return operations.sort((left, right) => {
    const byId = left.operationId.localeCompare(right.operationId);
    if (byId !== 0) {
      return byId;
    }
    const byPath = left.path.localeCompare(right.path);
    return byPath === 0 ? left.method.localeCompare(right.method) : byPath;
  });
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
