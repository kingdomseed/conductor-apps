import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { conductorOperations } from "../../packages/conductor-client/src/index.ts";
import { capture, writeJson } from "./lib.ts";

const DEFAULT_OPENAPI_URL = "https://api.conductor.build/v0/openapi.json";
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

interface OperationShape {
  readonly operationId: string;
  readonly method: string;
  readonly path: string;
}

interface CoverageMismatch {
  readonly kind: "missing-from-client" | "missing-from-spec" | "contract-mismatch";
  readonly operationId: string;
  readonly expected?: string;
  readonly actual?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSpecOperations(document: unknown): {
  readonly openapi: string;
  readonly operations: readonly OperationShape[];
} {
  if (!isRecord(document) || typeof document.openapi !== "string") {
    throw new Error("OpenAPI document is missing its version field.");
  }
  if (!isRecord(document.paths)) {
    throw new Error("OpenAPI document is missing its paths object.");
  }

  const operations: OperationShape[] = [];
  for (const [path, pathItem] of Object.entries(document.paths)) {
    if (!isRecord(pathItem)) {
      continue;
    }
    for (const [methodName, operation] of Object.entries(pathItem)) {
      const method = methodName.toUpperCase();
      if (!HTTP_METHODS.has(method) || !isRecord(operation)) {
        continue;
      }
      if (
        typeof operation.operationId !== "string" ||
        operation.operationId.length === 0
      ) {
        throw new Error(`OpenAPI operation ${method} ${path} has no operationId.`);
      }
      operations.push({ operationId: operation.operationId, method, path });
    }
  }
  operations.sort((left, right) => left.operationId.localeCompare(right.operationId));
  return { openapi: document.openapi, operations };
}

function compareOperations(
  specOperations: readonly OperationShape[],
  clientOperations: readonly OperationShape[],
): readonly CoverageMismatch[] {
  const specById = new Map(
    specOperations.map((operation) => [operation.operationId, operation]),
  );
  const clientById = new Map(
    clientOperations.map((operation) => [operation.operationId, operation]),
  );
  const mismatches: CoverageMismatch[] = [];

  for (const operation of specOperations) {
    const client = clientById.get(operation.operationId);
    if (!client) {
      mismatches.push({
        kind: "missing-from-client",
        operationId: operation.operationId,
      });
      continue;
    }
    const expected = `${operation.method} ${operation.path}`;
    const actual = `${client.method} ${client.path}`;
    if (expected !== actual) {
      mismatches.push({
        kind: "contract-mismatch",
        operationId: operation.operationId,
        expected,
        actual,
      });
    }
  }

  for (const operation of clientOperations) {
    if (!specById.has(operation.operationId)) {
      mismatches.push({ kind: "missing-from-spec", operationId: operation.operationId });
    }
  }
  return mismatches.sort((left, right) =>
    left.operationId.localeCompare(right.operationId),
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      output: { type: "string" },
      url: { type: "string", default: DEFAULT_OPENAPI_URL },
    },
    strict: true,
  });
  const sourceUrl = values.url ?? DEFAULT_OPENAPI_URL;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  let response: Response;
  try {
    response = await fetch(sourceUrl, { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    throw new Error(`OpenAPI fetch failed with HTTP ${response.status}.`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  const report = createCoverageReport(
    bytes,
    sourceUrl,
    (await capture(["git", "rev-parse", "HEAD"])).trim(),
  );

  if (values.output) {
    await writeJson(values.output, report);
  }
  console.log(
    `OpenAPI coverage: ${report.verdict.toUpperCase()} ` +
      `(${report.clientOperationCount}/${report.specOperationCount}, ${report.sha256})`,
  );
  for (const mismatch of report.mismatches) {
    console.error(`${mismatch.kind}: ${mismatch.operationId}`);
  }
  if (report.mismatches.length > 0) {
    process.exitCode = 1;
  }
}

export function createCoverageReport(
  bytes: Uint8Array,
  sourceUrl: string,
  commit: string,
) {
  const parsed = parseSpecOperations(JSON.parse(new TextDecoder().decode(bytes)));
  const clientOperations = Object.values(conductorOperations)
    .map((operation) => ({
      operationId: operation.operationId,
      method: operation.method,
      path: operation.pathTemplate,
    }))
    .sort((left, right) => left.operationId.localeCompare(right.operationId));
  const mismatches = compareOperations(parsed.operations, clientOperations);
  return {
    commit,
    sourceUrl,
    fetchedAt: new Date().toISOString(),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    openapi: parsed.openapi,
    specOperationCount: parsed.operations.length,
    clientOperationCount: clientOperations.length,
    operations: parsed.operations,
    mismatches,
    verdict: mismatches.length === 0 ? "pass" : "fail",
  };
}

if (import.meta.main) {
  await main();
}
