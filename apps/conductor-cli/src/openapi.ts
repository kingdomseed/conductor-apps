import { createHash } from "node:crypto";
import { CliError, interruptedError } from "./errors.ts";
import { isRecord } from "./output.ts";
import { compareOperationCoverage } from "./registry.ts";

export type OpenApiSummary = {
  title: string;
  version: string;
  sha256: string;
  operationIds: string[];
  coverage: { missing: string[]; extra: string[]; duplicates: string[] };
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
  const operationIds = extractOperationIds(parsed);
  return {
    raw,
    summary: {
      title: nestedString(parsed, "info", "title") ?? "Unknown",
      version: nestedString(parsed, "info", "version") ?? "Unknown",
      sha256: createHash("sha256").update(raw).digest("hex"),
      operationIds,
      coverage: compareOperationCoverage(operationIds),
    },
  };
}

function extractOperationIds(document: unknown): string[] {
  if (!isRecord(document) || !isRecord(document.paths)) {
    throw invalidOpenApi("missing paths object");
  }
  const ids: string[] = [];
  for (const pathItem of Object.values(document.paths)) {
    if (!isRecord(pathItem)) {
      continue;
    }
    for (const operation of Object.values(pathItem)) {
      if (isRecord(operation) && typeof operation.operationId === "string") {
        ids.push(operation.operationId);
      }
    }
  }
  return ids.sort();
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
