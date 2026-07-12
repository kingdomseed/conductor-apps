import { afterEach, describe, expect, test } from "bun:test";
import { parseEnvelope, runForTest } from "./test-utils.ts";

let server: ReturnType<typeof Bun.serve> | undefined;

afterEach(() => {
  server?.stop(true);
  server = undefined;
});

describe("real remote-client adapter against a fake HTTP server", () => {
  test("forwards env-only credentials and preserves unknown success fields", async () => {
    let requestHeaders: Headers | undefined;
    server = Bun.serve({
      port: 0,
      fetch: (request) => {
        requestHeaders = request.headers;
        const url = new URL(request.url);
        if (url.pathname !== "/v0/projects") {
          return Response.json(
            { userMessage: "Not found", code: "NOT_FOUND" },
            {
              status: 404,
            },
          );
        }
        return Response.json({
          data: [
            {
              id: "project_test",
              name: "Test project",
              gitRemote: "https://example.test/repository.git",
              futureServerField: { preserved: true },
            },
          ],
          offset: 0,
          hasMore: false,
          futurePageField: "preserved",
        });
      },
    });
    const run = await runForTest(["--json", "projects", "list"], {
      remote: true,
      env: {
        CONDUCTOR_API_KEY: "http_test_key",
        CONDUCTOR_API_URL: `http://127.0.0.1:${server.port}`,
        CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
        CONDUCTOR_SESSION_ID: "caller_session",
      },
    });
    expect(run.exitCode).toBe(0);
    expect(requestHeaders?.get("authorization")).toBe("Bearer http_test_key");
    expect(requestHeaders?.get("x-conductor-session-id")).toBe("caller_session");
    expect(parseEnvelope(run.stdout)).toMatchObject({
      data: {
        data: [{ futureServerField: { preserved: true } }],
        futurePageField: "preserved",
      },
      ok: true,
    });
  });

  test("maps a malformed remote success response to schema drift", async () => {
    server = Bun.serve({
      port: 0,
      fetch: () => Response.json({ data: "not-an-array", hasMore: false, offset: 0 }),
    });
    const run = await runForTest(["--json", "projects", "list"], {
      remote: true,
      env: {
        CONDUCTOR_API_KEY: "http_test_key",
        CONDUCTOR_API_URL: `http://127.0.0.1:${server.port}`,
        CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
      },
    });
    expect(run.exitCode).toBe(5);
    expect(run.stderr).toBe("");
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "schema_drift", kind: "api" },
      ok: false,
    });
  });

  test("SIGINT-style cancellation aborts an in-flight remote request", async () => {
    server = Bun.serve({
      port: 0,
      fetch: async () => {
        await Bun.sleep(10_000);
        return Response.json({ data: [], offset: 0, hasMore: false });
      },
    });
    const controller = new AbortController();
    const startedAt = performance.now();
    const pending = runForTest(["--json", "projects", "list"], {
      remote: true,
      signal: controller.signal,
      env: {
        CONDUCTOR_API_KEY: "http_test_key",
        CONDUCTOR_API_URL: `http://127.0.0.1:${server.port}`,
        CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
      },
    });
    setTimeout(() => controller.abort(new DOMException("Interrupted", "AbortError")), 10);
    const run = await pending;
    expect(run.exitCode).toBe(130);
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  test("openapi --raw intentionally bypasses the JSON envelope", async () => {
    const raw = '{"openapi":"3.0.3","info":{"title":"Exact"},"paths":{}}';
    server = Bun.serve({
      port: 0,
      fetch: () => new Response(raw, { headers: { "Content-Type": "application/json" } }),
    });
    const run = await runForTest(["--json", "openapi", "--raw"], {
      remote: true,
      env: {
        CONDUCTOR_API_KEY: "http_test_key",
        CONDUCTOR_API_URL: `http://127.0.0.1:${server.port}`,
        CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
      },
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(raw);
    expect(run.stderr).toBe("");
  });
});
