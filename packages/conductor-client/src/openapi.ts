const OPENAPI_OPERATION_METHODS = new Set<string>([
  "GET",
  "PUT",
  "POST",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "PATCH",
  "TRACE",
]);

export type OpenApiHttpMethod =
  | "GET"
  | "PUT"
  | "POST"
  | "DELETE"
  | "OPTIONS"
  | "HEAD"
  | "PATCH"
  | "TRACE";

export type ApiOperationShape = {
  readonly operationId: string;
  readonly method: OpenApiHttpMethod;
  readonly path: string;
};

export type OperationContractMismatch = {
  readonly operationId: string;
  readonly expected: string;
  readonly actual: string;
};

export type OperationCoverage = {
  /** Operations present in the OpenAPI document but absent from the client registry. */
  readonly missing: string[];
  /** Operations present in the client registry but absent from the OpenAPI document. */
  readonly extra: string[];
  /** Operation IDs repeated on either side of the comparison. */
  readonly duplicates: string[];
  readonly mismatches: OperationContractMismatch[];
};

export class OpenApiOperationShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenApiOperationShapeError";
  }
}

export function parseOpenApiOperationShapes(document: unknown): ApiOperationShape[] {
  if (!isRecord(document) || !isRecord(document.paths)) {
    throw new OpenApiOperationShapeError("missing paths object");
  }

  const operations: ApiOperationShape[] = [];
  for (const [path, pathItem] of Object.entries(document.paths)) {
    if (!isRecord(pathItem)) {
      continue;
    }
    for (const [methodName, operation] of Object.entries(pathItem)) {
      const method = methodName.toUpperCase();
      if (!isOpenApiHttpMethod(method)) {
        continue;
      }
      if (!isRecord(operation)) {
        throw new OpenApiOperationShapeError(
          `operation ${method} ${path} is not an object`,
        );
      }
      if (
        typeof operation.operationId !== "string" ||
        operation.operationId.trim().length === 0
      ) {
        throw new OpenApiOperationShapeError(
          `operation ${method} ${path} has no operationId`,
        );
      }
      operations.push({ operationId: operation.operationId, method, path });
    }
  }

  return operations.sort(compareOperationShapes);
}

export function compareOperationCoverage(
  expectedOperations: readonly ApiOperationShape[],
  actualOperations: readonly ApiOperationShape[],
): OperationCoverage {
  const expectedIds = expectedOperations.map(({ operationId }) => operationId);
  const actualIds = actualOperations.map(({ operationId }) => operationId);
  const expectedIdSet = new Set(expectedIds);
  const actualIdSet = new Set(actualIds);
  const expectedById = uniqueOperationsById(expectedOperations);
  const actualById = uniqueOperationsById(actualOperations);

  const mismatches: OperationContractMismatch[] = [];
  for (const operationId of [...expectedIdSet].sort(compareText)) {
    const expected = expectedById.get(operationId);
    const actual = actualById.get(operationId);
    if (expected === undefined || actual === undefined) {
      continue;
    }
    const expectedContract = formatOperationShape(expected);
    const actualContract = formatOperationShape(actual);
    if (expectedContract !== actualContract) {
      mismatches.push({
        operationId,
        expected: expectedContract,
        actual: actualContract,
      });
    }
  }

  return {
    missing: [...actualIdSet].filter((id) => !expectedIdSet.has(id)).sort(compareText),
    extra: [...expectedIdSet].filter((id) => !actualIdSet.has(id)).sort(compareText),
    duplicates: [
      ...new Set([...duplicateIds(expectedIds), ...duplicateIds(actualIds)]),
    ].sort(compareText),
    mismatches,
  };
}

function compareOperationShapes(
  left: ApiOperationShape,
  right: ApiOperationShape,
): number {
  const byId = compareText(left.operationId, right.operationId);
  if (byId !== 0) {
    return byId;
  }
  const byPath = compareText(left.path, right.path);
  return byPath === 0 ? compareText(left.method, right.method) : byPath;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function duplicateIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      duplicates.add(id);
    }
    seen.add(id);
  }
  return [...duplicates];
}

function uniqueOperationsById(
  operations: readonly ApiOperationShape[],
): ReadonlyMap<string, ApiOperationShape> {
  const byId = new Map<string, ApiOperationShape>();
  for (const operation of [...operations].sort(compareOperationShapes)) {
    if (!byId.has(operation.operationId)) {
      byId.set(operation.operationId, operation);
    }
  }
  return byId;
}

function formatOperationShape(operation: ApiOperationShape): string {
  return `${operation.method} ${operation.path}`;
}

function isOpenApiHttpMethod(value: string): value is OpenApiHttpMethod {
  return OPENAPI_OPERATION_METHODS.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
