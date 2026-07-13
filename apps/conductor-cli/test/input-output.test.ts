import { describe, expect, test } from "bun:test";
import { CliError } from "../src/errors.ts";
import {
  parseDuration,
  parseNonNegativeInteger,
  parsePositiveInteger,
  redactRequest,
  resolveMessageId,
} from "../src/input.ts";
import { redactDiagnostic, renderList, stableJson, writeError } from "../src/output.ts";
import type { CliIo } from "../src/types.ts";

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

  test("uses a stable preview message ID without weakening execution IDs", () => {
    expect(resolveMessageId(undefined, true)).toBe(resolveMessageId(undefined, true));
    expect(resolveMessageId("caller-id", true)).toBe("caller-id");
    expect(resolveMessageId("caller-id", false)).toBe("caller-id");
    const firstExecutionId = resolveMessageId(undefined, false);
    const secondExecutionId = resolveMessageId(undefined, false);
    expect(firstExecutionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(secondExecutionId).not.toBe(firstExecutionId);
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

describe("diagnostic redaction", () => {
  test("redacts Conductor authorization and signed URL query values", () => {
    const redacted = redactDiagnostic(
      "Authorization: Conductor conductor-secret " +
        "https://example.test/path?apiKey=api-secret&sig=signature-secret&safe=visible",
    );
    expect(redacted).not.toContain("conductor-secret");
    expect(redacted).not.toContain("api-secret");
    expect(redacted).not.toContain("signature-secret");
    expect(redacted).toContain("safe=visible");
    expect(redacted).toContain("[REDACTED]");
  });

  test("redacts structured error details by sensitive key without changing safe fields", () => {
    const stdout: string[] = [];
    const io: CliIo = {
      env: {},
      stdin: new ReadableStream<Uint8Array>(),
      stdout: (value) => stdout.push(value),
      stderr: () => undefined,
      now: () => 0,
      sleep: async () => undefined,
    };
    const details = {
      status: "failed",
      count: 2,
      nested: {
        prompt: "private prompt",
        query: "SELECT private_data",
        token: "ordinary-looking-token-value",
        api_key: "underscore-api-key",
        accessToken: "camel-access-token",
        client_secret: "underscore-client-secret",
        safe: "visible",
        public_key: "public-value",
      },
      env: { MY_SECRET: "ordinary-environment-value" },
      environment: { group: { ANOTHER_SECRET: "nested-environment-value" } },
      items: [{ message: "private message", id: "event_123" }],
      credentialLikeValue: "sk_not_safe",
    };

    writeError(
      io,
      "messages send",
      new CliError("Request failed.", {
        kind: "api",
        code: "remote_failure",
        exitCode: 5,
        details,
      }),
      true,
      false,
    );

    const serialized = stdout.join("");
    expect(serialized).not.toContain("private prompt");
    expect(serialized).not.toContain("SELECT private_data");
    expect(serialized).not.toContain("ordinary-looking-token-value");
    expect(serialized).not.toContain("underscore-api-key");
    expect(serialized).not.toContain("camel-access-token");
    expect(serialized).not.toContain("underscore-client-secret");
    expect(serialized).not.toContain("private message");
    expect(serialized).not.toContain("ordinary-environment-value");
    expect(serialized).not.toContain("nested-environment-value");
    expect(serialized).not.toContain("sk_not_safe");
    expect(JSON.parse(serialized)).toMatchObject({
      error: {
        details: {
          status: "failed",
          count: 2,
          nested: { safe: "visible", public_key: "public-value" },
          env: { MY_SECRET: "[REDACTED]" },
          environment: { group: { ANOTHER_SECRET: "[REDACTED]" } },
          items: [{ id: "event_123" }],
        },
      },
    });
  });
});
