import { describe, expect, test } from "bun:test";
import {
  parseDuration,
  parseNonNegativeInteger,
  parsePositiveInteger,
  redactRequest,
} from "../src/input.ts";
import { renderList, stableJson } from "../src/output.ts";

describe("input boundaries", () => {
  test("parses supported durations and integers", () => {
    expect(parseDuration("500ms", "Timeout")).toBe(500);
    expect(parseDuration("2s", "Timeout")).toBe(2_000);
    expect(parseDuration("30m", "Timeout")).toBe(1_800_000);
    expect(parseDuration("1h", "Timeout")).toBe(3_600_000);
    expect(parsePositiveInteger("10", "Limit")).toBe(10);
    expect(parseNonNegativeInteger("0", "Offset")).toBe(0);
  });

  test("rejects invalid numeric input", () => {
    expect(() => parseDuration("0s", "Timeout")).toThrow("outside");
    expect(() => parseDuration("1d", "Timeout")).toThrow("positive duration");
    expect(() => parsePositiveInteger("0", "Limit")).toThrow("positive integer");
    expect(() => parseNonNegativeInteger("-1", "Offset")).toThrow("non-negative");
  });

  test("redacts prompts, transcript SQL, and environment values", () => {
    const redacted = redactRequest({
      body: {
        message: "secret prompt",
        query: "SELECT private_data",
        env: { TOKEN: "secret token" },
        name: "private workspace name",
      },
    });
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain("secret prompt");
    expect(serialized).not.toContain("SELECT private_data");
    expect(serialized).not.toContain("secret token");
    expect(serialized).not.toContain("private workspace name");
    expect(serialized).toContain("sha256");
    expect(serialized).toContain("TOKEN");
  });
});

describe("deterministic output", () => {
  test("sorts object keys recursively without losing fields", () => {
    expect(stableJson({ z: 1, a: { y: 2, b: 3 } })).toBe('{"a":{"b":3,"y":2},"z":1}\n');
  });

  test("renders empty and populated pages consistently", () => {
    expect(renderList({ data: [] }, ["id"])).toBe("No results.");
    expect(renderList({ data: [{ id: "one", name: "First" }] }, ["id", "name"])).toBe(
      "1.\n  id: one\n  name: First",
    );
  });
});
