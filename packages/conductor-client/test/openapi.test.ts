import { describe, expect, test } from "bun:test";
import {
  type ApiOperationShape,
  compareOperationCoverage,
  OpenApiOperationShapeError,
  parseOpenApiOperationShapes,
} from "../src/openapi.ts";

describe("OpenAPI operation shapes", () => {
  test("parses every OpenAPI operation method in deterministic order", () => {
    const operations = parseOpenApiOperationShapes({
      paths: {
        "/z": { trace: { operationId: "z.trace" }, parameters: [] },
        "/a": {
          delete: { operationId: "a.delete" },
          patch: { operationId: "a.patch" },
          post: { operationId: "a.post" },
          put: { operationId: "a.put" },
          options: { operationId: "same" },
          head: { operationId: "same" },
          get: { operationId: "a.get" },
        },
      },
    });

    expect(operations).toEqual([
      { operationId: "a.delete", method: "DELETE", path: "/a" },
      { operationId: "a.get", method: "GET", path: "/a" },
      { operationId: "a.patch", method: "PATCH", path: "/a" },
      { operationId: "a.post", method: "POST", path: "/a" },
      { operationId: "a.put", method: "PUT", path: "/a" },
      { operationId: "same", method: "HEAD", path: "/a" },
      { operationId: "same", method: "OPTIONS", path: "/a" },
      { operationId: "z.trace", method: "TRACE", path: "/z" },
    ]);
  });

  test.each(["", "   "])("rejects an empty operationId %j", (operationId) => {
    expect(() =>
      parseOpenApiOperationShapes({
        paths: { "/v0/projects": { get: { operationId } } },
      }),
    ).toThrow(OpenApiOperationShapeError);
  });

  test("reports missing, extra, duplicate, method, and path drift", () => {
    const expected: ApiOperationShape[] = [
      { operationId: "duplicate", method: "GET", path: "/duplicate" },
      { operationId: "duplicate", method: "GET", path: "/duplicate" },
      { operationId: "expected-only", method: "GET", path: "/expected" },
      { operationId: "drift", method: "GET", path: "/old" },
    ];
    const actual: ApiOperationShape[] = [
      { operationId: "actual-only", method: "POST", path: "/actual" },
      { operationId: "drift", method: "POST", path: "/new" },
    ];

    expect(compareOperationCoverage(expected, actual)).toEqual({
      missing: ["actual-only"],
      extra: ["duplicate", "expected-only"],
      duplicates: ["duplicate"],
      mismatches: [
        {
          operationId: "drift",
          expected: "GET /old",
          actual: "POST /new",
        },
      ],
    });
  });
});
