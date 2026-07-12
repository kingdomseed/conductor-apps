import { describe, expect, test } from "bun:test";
import {
  type ApiOperationShape,
  compareOperationCoverage,
  conductorOperationIds,
  conductorOperations,
} from "@conductor-apps/conductor-client";
import {
  apiOperationIds,
  apiOperationShapes,
  commandContracts,
  referencedOperationIds,
} from "../src/registry.ts";

describe("command registry", () => {
  test("defines unique paths and realistic examples for every leaf", () => {
    const paths = commandContracts.map((contract) => contract.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const contract of commandContracts) {
      expect(contract.description.endsWith(".")).toBe(true);
      expect(contract.examples.length).toBeGreaterThan(0);
      expect(contract.acceptance.argv.length).toBeGreaterThan(0);
      expect(contract.acceptance.argv.slice(0, contract.path.split(" ").length)).toEqual(
        contract.path.split(" "),
      );
      if (contract.acceptance.dryRunArgv !== undefined) {
        expect(contract.acceptance.dryRunArgv).toContain("--dry-run");
      }
      for (const example of contract.examples) {
        expect(
          example.startsWith("conductor-cloud ") ||
            example.includes("| conductor-cloud "),
        ).toBe(true);
      }
    }
  });

  test("maps all nineteen API operations exactly once", () => {
    expect(apiOperationIds().sort()).toEqual([...conductorOperationIds].sort());
    expect(new Set(apiOperationIds()).size).toBe(conductorOperationIds.length);
    expect(referencedOperationIds()).toEqual([...conductorOperationIds].sort());
    expect(compareOperationCoverage(apiOperationShapes(), canonicalOperations())).toEqual(
      {
        duplicates: [],
        extra: [],
        missing: [],
        mismatches: [],
      },
    );
  });

  test("reports missing, extra, and duplicate operations", () => {
    const coverage = compareOperationCoverage(apiOperationShapes(), [
      canonicalOperation("projects.list"),
      { operationId: "future.operation", method: "GET", path: "/v0/future" },
    ]);
    expect(coverage.missing).toEqual(["future.operation"]);
    expect(coverage.extra).toContain("me.get");
    expect(coverage.duplicates).toEqual([]);
  });

  test("reports method and path drift even when operation IDs match", () => {
    const operations: ApiOperationShape[] = canonicalOperations().map((operation) =>
      operation.operationId === "projects.list"
        ? { ...operation, method: "POST", path: "/v0/renamed-projects" }
        : operation,
    );

    expect(compareOperationCoverage(apiOperationShapes(), operations)).toEqual({
      duplicates: [],
      extra: [],
      missing: [],
      mismatches: [
        {
          operationId: "projects.list",
          expected: "GET /v0/projects",
          actual: "POST /v0/renamed-projects",
        },
      ],
    });
  });
});

function canonicalOperations() {
  return conductorOperationIds.map(canonicalOperation);
}

function canonicalOperation(operationId: (typeof conductorOperationIds)[number]) {
  const operation = conductorOperations[operationId];
  return {
    operationId,
    method: operation.method,
    path: operation.pathTemplate,
  };
}
