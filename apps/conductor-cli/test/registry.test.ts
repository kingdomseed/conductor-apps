import { describe, expect, test } from "bun:test";
import { conductorOperationIds } from "@conductor-apps/conductor-client";
import {
  apiOperationIds,
  commandContracts,
  compareOperationCoverage,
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
    expect(compareOperationCoverage(conductorOperationIds)).toEqual({
      duplicates: [],
      extra: [],
      missing: [],
    });
  });

  test("reports missing, extra, and duplicate operations", () => {
    const coverage = compareOperationCoverage(["projects.list", "future.operation"]);
    expect(coverage.missing).toEqual(["future.operation"]);
    expect(coverage.extra).toContain("me.get");
    expect(coverage.duplicates).toEqual([]);
  });
});
