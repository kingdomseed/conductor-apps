import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import {
  type ApiOperationShape,
  compareOperationCoverage,
  conductorOperations,
  parseOpenApiOperationShapes,
} from "../../packages/conductor-client/src/index.ts";
import { capture, writeJson } from "./lib.ts";

const DEFAULT_OPENAPI_URL = "https://api.conductor.build/v0/openapi.json";

interface CoverageMismatch {
  readonly kind:
    | "missing-from-client"
    | "missing-from-spec"
    | "duplicate-operation"
    | "contract-mismatch";
  readonly operationId: string;
  readonly expected?: string;
  readonly actual?: string;
}

function parseSpecOperations(document: unknown): {
  readonly openapi: string;
  readonly operations: readonly ApiOperationShape[];
} {
  if (
    typeof document !== "object" ||
    document === null ||
    Array.isArray(document) ||
    !("openapi" in document) ||
    typeof document.openapi !== "string"
  ) {
    throw new Error("OpenAPI document is missing its version field.");
  }
  return { openapi: document.openapi, operations: parseOpenApiOperationShapes(document) };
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
  const coverage = compareOperationCoverage(clientOperations, parsed.operations);
  const mismatches: CoverageMismatch[] = [
    ...coverage.missing.map(
      (operationId): CoverageMismatch => ({
        kind: "missing-from-client",
        operationId,
      }),
    ),
    ...coverage.extra.map(
      (operationId): CoverageMismatch => ({
        kind: "missing-from-spec",
        operationId,
      }),
    ),
    ...coverage.duplicates.map(
      (operationId): CoverageMismatch => ({
        kind: "duplicate-operation",
        operationId,
      }),
    ),
    ...coverage.mismatches.map(
      (mismatch): CoverageMismatch => ({
        kind: "contract-mismatch",
        operationId: mismatch.operationId,
        expected: mismatch.actual,
        actual: mismatch.expected,
      }),
    ),
  ].sort((left, right) => {
    const byId = left.operationId.localeCompare(right.operationId);
    return byId === 0 ? left.kind.localeCompare(right.kind) : byId;
  });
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
