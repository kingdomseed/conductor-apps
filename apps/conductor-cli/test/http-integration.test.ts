import { afterEach, describe, expect, test } from "bun:test";
import { conductorOperations } from "@conductor-apps/conductor-client";
import { parseEnvelope, runForTest } from "./test-utils.ts";

let server: ReturnType<typeof Bun.serve> | undefined;

afterEach(() => {
  server?.stop(true);
  server = undefined;
});

describe("real remote-client adapter against a fake HTTP server", () => {
  test("doctor accepts an exact live OpenAPI operation contract", async () => {
    server = Bun.serve({
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/me"
          ? Response.json({ userId: "user_test", authMethod: "api-key" })
          : Response.json(openApiDocument()),
    });

    const run = await runForTest(["--json", "doctor"], {
      remote: true,
      env: remoteEnvironment(server.port),
    });

    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: true,
      data: {
        healthy: true,
        checks: {
          openapi: {
            coverage: { duplicates: [], extra: [], missing: [], mismatches: [] },
          },
        },
      },
    });
  });

  test("doctor rejects method and path drift with unchanged operation IDs", async () => {
    server = Bun.serve({
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/me"
          ? Response.json({ userId: "user_test", authMethod: "api-key" })
          : Response.json(
              openApiDocument({
                operationId: "projects.list",
                method: "POST",
                path: "/v0/renamed-projects",
              }),
            ),
    });

    const run = await runForTest(["--json", "doctor"], {
      remote: true,
      env: remoteEnvironment(server.port),
    });

    expect(run.exitCode).toBe(5);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: false,
      error: {
        code: "openapi_coverage_mismatch",
        details: {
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
        },
      },
    });
  });

  test("doctor rejects an empty operation ID", async () => {
    server = Bun.serve({
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/me"
          ? Response.json({ userId: "user_test", authMethod: "api-key" })
          : Response.json(
              openApiDocument({
                operationId: "projects.list",
                emittedOperationId: "",
                method: "GET",
                path: "/v0/projects",
              }),
            ),
    });

    const run = await runForTest(["--json", "doctor"], {
      remote: true,
      env: remoteEnvironment(server.port),
    });

    expect(run.exitCode).toBe(5);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: false,
      error: { code: "invalid_openapi_document" },
    });
  });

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

  test("SIGINT-style cancellation aborts a stalled remote response body", async () => {
    server = Bun.serve({ port: 0, fetch: () => stalledJsonResponse() });
    const controller = new AbortController();
    const pending = runForTest(["--json", "projects", "list"], {
      remote: true,
      signal: controller.signal,
      env: remoteEnvironment(server.port),
    });
    setTimeout(() => controller.abort(new DOMException("Interrupted", "AbortError")), 10);
    const run = await pending;
    expect(run.exitCode).toBe(130);
  });

  test("request timeout classifies a stalled remote response body as network", async () => {
    server = Bun.serve({ port: 0, fetch: () => stalledJsonResponse() });
    const run = await runForTest(
      ["--json", "--request-timeout", "20ms", "projects", "list"],
      {
        remote: true,
        env: remoteEnvironment(server.port),
      },
    );
    expect(run.exitCode).toBe(8);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: false,
      error: { kind: "network", code: "REQUEST_TIMEOUT" },
    });
  });

  test("wait timeout bounds an in-flight polling request", async () => {
    server = Bun.serve({
      port: 0,
      fetch: async () => {
        await Bun.sleep(10_000);
        return Response.json({
          workspaceId: "workspace_test",
          status: "initializing",
          updatedAt: "2026-07-12T00:00:00Z",
        });
      },
    });
    const startedAt = performance.now();
    const run = await runForTest(
      [
        "--json",
        "workspaces",
        "wait",
        "workspace_test",
        "--timeout",
        "20ms",
        "--interval",
        "10ms",
      ],
      {
        remote: true,
        env: remoteEnvironment(server.port),
      },
    );
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(run.exitCode).toBe(8);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: false,
      error: { kind: "network", code: "timeout" },
    });
  });

  test("SIGINT-style cancellation aborts a stalled raw OpenAPI body", async () => {
    server = Bun.serve({ port: 0, fetch: () => stalledJsonResponse() });
    const controller = new AbortController();
    const pending = runForTest(["openapi", "--raw"], {
      remote: true,
      signal: controller.signal,
      env: remoteEnvironment(server.port),
    });
    setTimeout(() => controller.abort(new DOMException("Interrupted", "AbortError")), 10);
    const run = await pending;
    expect(run.exitCode).toBe(130);
    expect(run.stdout).toBe("");
  });

  test("SIGINT-style cancellation aborts doctor during its OpenAPI body", async () => {
    server = Bun.serve({
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/me"
          ? Response.json({ userId: "user_test", authMethod: "api-key" })
          : stalledJsonResponse(),
    });
    const controller = new AbortController();
    const pending = runForTest(["doctor"], {
      remote: true,
      signal: controller.signal,
      env: remoteEnvironment(server.port),
    });
    setTimeout(() => controller.abort(new DOMException("Interrupted", "AbortError")), 20);
    const run = await pending;
    expect(run.exitCode).toBe(130);
  });

  test("SIGINT-style cancellation aborts OpenAPI requests before headers", async () => {
    server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        if (new URL(request.url).pathname === "/me") {
          return Response.json({ userId: "user_test", authMethod: "api-key" });
        }
        await Bun.sleep(10_000);
        return Response.json({ openapi: "3.0.3", info: {}, paths: {} });
      },
    });
    for (const argv of [["openapi", "--raw"], ["doctor"]] as const) {
      const controller = new AbortController();
      const pending = runForTest(argv, {
        remote: true,
        signal: controller.signal,
        env: remoteEnvironment(server.port),
      });
      setTimeout(
        () => controller.abort(new DOMException("Interrupted", "AbortError")),
        10,
      );
      expect((await pending).exitCode).toBe(130);
    }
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

  test("openapi --raw routes failures through the selected error format", async () => {
    server = Bun.serve({ port: 0, fetch: () => new Response(null, { status: 503 }) });
    const environment = remoteEnvironment(server.port);

    const human = await runForTest(["openapi", "--raw"], {
      remote: true,
      env: environment,
    });
    expect(human.exitCode).toBe(5);
    expect(human.stdout).toBe("");
    expect(human.stderr).toBe("Error: OpenAPI request failed with HTTP 503.\n");

    const json = await runForTest(["--json", "openapi", "--raw"], {
      remote: true,
      env: environment,
    });
    expect(json.exitCode).toBe(5);
    expect(json.stderr).toBe("");
    expect(parseEnvelope(json.stdout)).toMatchObject({
      ok: false,
      error: { kind: "api", status: 503 },
      meta: { command: "openapi" },
    });
  });
});

function stalledJsonResponse(): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{"));
      },
    }),
    { headers: { "Content-Type": "application/json" } },
  );
}

function remoteEnvironment(port: number | undefined): Record<string, string> {
  if (port === undefined) {
    throw new Error("Fake HTTP server did not bind a port.");
  }
  return {
    CONDUCTOR_API_KEY: "http_test_key",
    CONDUCTOR_API_URL: `http://127.0.0.1:${port}`,
    CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
  };
}

function openApiDocument(replacement?: {
  operationId: string;
  emittedOperationId?: string;
  method: string;
  path: string;
}): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const operation of Object.values(conductorOperations)) {
    const operationShape =
      replacement?.operationId === operation.operationId ? replacement : operation;
    const path = "path" in operationShape ? operationShape.path : operation.pathTemplate;
    const pathItem = paths[path] ?? {};
    pathItem[operationShape.method.toLowerCase()] = {
      operationId:
        "emittedOperationId" in operationShape
          ? operationShape.emittedOperationId
          : operation.operationId,
    };
    paths[path] = pathItem;
  }
  return {
    openapi: "3.1.0",
    info: { title: "Fake Conductor Cloud", version: "0.0.0-test" },
    paths,
  };
}
