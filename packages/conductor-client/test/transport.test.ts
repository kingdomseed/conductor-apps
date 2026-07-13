import { describe, expect, test } from "bun:test";
import {
  ConductorApiError,
  ConductorClient,
  ConductorConfigurationError,
  ConductorSchemaError,
} from "../src/index.ts";

const API_KEY = "test-api-key";
const identity = {
  userId: "user-1",
  authMethod: "api-key",
  futureField: { preserved: true },
};

function json(data: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
}

describe("Conductor transport", () => {
  test("forwards authorization and optional Conductor session headers", async () => {
    const client = new ConductorClient({
      apiKey: API_KEY,
      sessionId: "control-session",
      fetch: async (_input, init) => {
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe(`Bearer ${API_KEY}`);
        expect(headers.get("X-Conductor-Session-Id")).toBe("control-session");
        return json(identity);
      },
    });

    const result = await client.identity.get();
    expect(result.futureField).toEqual({ preserved: true });
  });

  test("retries safe GETs at most three times and honors Retry-After", async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const client = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () => {
        attempts += 1;
        return attempts < 3
          ? json(
              { userMessage: "Slow down", code: "RATE_LIMIT", retryable: true },
              { status: 429, headers: { "Retry-After": "2" } },
            )
          : json(identity);
      },
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
      },
    });

    await client.identity.get();
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([2_000, 2_000]);
  });

  test("caps untrusted Retry-After delays", async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const client = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () => {
        attempts += 1;
        return attempts === 1
          ? json(
              { userMessage: "Slow down", code: "RATE_LIMIT" },
              { status: 429, headers: { "Retry-After": "86400" } },
            )
          : json(identity);
      },
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
      },
    });

    await client.identity.get();
    expect(sleeps).toEqual([30_000]);
  });

  test("allows structured retryability to suppress but not expand safe retries", async () => {
    let suppressedAttempts = 0;
    const suppressed = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () => {
        suppressedAttempts += 1;
        return json({ userMessage: "Do not retry", retryable: false }, { status: 503 });
      },
      sleep: async () => {
        throw new Error("retry should be suppressed");
      },
    });
    await expect(suppressed.identity.get()).rejects.toMatchObject({ retryable: false });
    expect(suppressedAttempts).toBe(1);

    let nonWhitelistedAttempts = 0;
    const nonWhitelisted = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () => {
        nonWhitelistedAttempts += 1;
        return json(
          { userMessage: "Do not expand the whitelist", retryable: true },
          { status: 500 },
        );
      },
      sleep: async () => {
        throw new Error("non-whitelisted status should not retry");
      },
    });
    await expect(nonWhitelisted.identity.get()).rejects.toMatchObject({
      retryable: true,
    });
    expect(nonWhitelistedAttempts).toBe(1);
  });

  test("propagates caller cancellation through an in-flight fetch", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Interrupted", "AbortError");
    const client = new ConductorClient({
      apiKey: API_KEY,
      signal: controller.signal,
      fetch: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    });
    const pending = client.identity.get();
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  test("caller cancellation wins when fetch resolves after abort", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Interrupted", "AbortError");
    const client = new ConductorClient({
      apiKey: API_KEY,
      signal: controller.signal,
      fetch: async () => {
        controller.abort(reason);
        return json(identity);
      },
    });

    await expect(client.identity.get()).rejects.toBe(reason);
  });

  test("caller cancellation wins when a response body resolves after abort", async () => {
    for (const status of [200, 500]) {
      const controller = new AbortController();
      const reason = new DOMException("Interrupted", "AbortError");
      const client = new ConductorClient({
        apiKey: API_KEY,
        signal: controller.signal,
        fetch: async () =>
          responseWithText(
            async () => {
              controller.abort(reason);
              return "";
            },
            { status },
          ),
      });

      await expect(client.identity.get()).rejects.toBe(reason);
    }
  });

  test("request timeout wins when a response body resolves after its deadline", async () => {
    const client = new ConductorClient({
      apiKey: API_KEY,
      requestTimeoutMs: 5,
      fetch: async () =>
        responseWithText(async () => {
          await Bun.sleep(20);
          return "";
        }),
    });

    await expect(client.identity.get()).rejects.toMatchObject({
      kind: "timeout",
      code: "REQUEST_TIMEOUT",
    });
  });

  test("propagates caller cancellation through retry sleep", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Interrupted", "AbortError");
    const sleepStarted = Promise.withResolvers<void>();
    const client = new ConductorClient({
      apiKey: API_KEY,
      signal: controller.signal,
      fetch: async () => json({ userMessage: "Unavailable" }, { status: 503 }),
      sleep: async (_milliseconds, signal) => {
        sleepStarted.resolve();
        if (signal?.aborted === true) {
          throw signal.reason;
        }
        return new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      },
    });
    const pending = client.identity.get();
    await sleepStarted.promise;
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  test("classifies a request timeout during response body reading", async () => {
    const client = new ConductorClient({
      apiKey: API_KEY,
      requestTimeoutMs: 10,
      fetch: async (_input, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("{"));
              init?.signal?.addEventListener(
                "abort",
                () => controller.error(init.signal?.reason),
                { once: true },
              );
            },
          }),
        ),
    });

    try {
      await client.identity.get();
      throw new Error("expected request timeout");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorApiError);
      if (error instanceof ConductorApiError) {
        expect(error.kind).toBe("timeout");
        expect(error.code).toBe("REQUEST_TIMEOUT");
      }
    }
  });

  test("retries successful responses whose body stream fails as network errors", async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const client = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () => {
        attempts += 1;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new TypeError("connection reset while reading body"));
            },
          }),
        );
      },
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
      },
    });

    try {
      await client.identity.get();
      throw new Error("expected network failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorApiError);
      if (error instanceof ConductorApiError) {
        expect(error.kind).toBe("network");
        expect(error.code).toBe("NETWORK_ERROR");
        expect(error.retryable).toBeTrue();
      }
    }
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([250, 500]);
  });

  test("classifies a completed malformed response body as schema drift", async () => {
    const client = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () => new Response("{"),
    });

    try {
      await client.identity.get();
      throw new Error("expected schema drift");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorSchemaError);
      if (error instanceof ConductorSchemaError) {
        expect(error.operationId).toBe("me.get");
        expect(error.issues).toEqual(["(root): response body is not valid JSON"]);
      }
    }
  });

  test("retries read-only SQL despite POST and never retries mutations", async () => {
    let sqlAttempts = 0;
    const sqlClient = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () => {
        sqlAttempts += 1;
        return sqlAttempts === 1
          ? json({ userMessage: "Unavailable" }, { status: 503 })
          : json({ rows: [], rowCount: 0, truncated: false });
      },
      sleep: async () => {},
    });
    await sqlClient.transcripts.query({ query: "SELECT 1" });
    expect(sqlAttempts).toBe(2);

    let mutationAttempts = 0;
    const mutationClient = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () => {
        mutationAttempts += 1;
        return json({ userMessage: "Unavailable" }, { status: 503 });
      },
      sleep: async () => {},
    });
    await expect(
      mutationClient.workspaces.create({ projectId: "project-1" }),
    ).rejects.toBeInstanceOf(ConductorApiError);
    expect(mutationAttempts).toBe(1);
  });

  test("preserves structured API error fields and response metadata", async () => {
    const client = new ConductorClient({
      apiKey: API_KEY,
      fetch: async () =>
        json(
          {
            userMessage: "Permission denied",
            debugMessage: "policy rejected operation",
            code: "FORBIDDEN",
            retryable: false,
            source: "network",
            details: { policy: "owner-only", attempts: 1 },
            underlying: [{ userMessage: "Token scope missing", code: "SCOPE" }],
            futureErrorField: "preserved",
          },
          {
            status: 403,
            headers: {
              "Retry-After": "1",
              "X-Conductor-Request-Id": "request-123",
            },
          },
        ),
    });

    try {
      await client.identity.get();
      throw new Error("expected ConductorApiError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorApiError);
      if (error instanceof ConductorApiError) {
        expect(error.status).toBe(403);
        expect(error.code).toBe("FORBIDDEN");
        expect(error.userMessage).toBe("Permission denied");
        expect(error.debugMessage).toBe("policy rejected operation");
        expect(error.retryable).toBeFalse();
        expect(error.details).toEqual({ policy: "owner-only", attempts: 1 });
        expect(error.underlying[0]?.code).toBe("SCOPE");
        expect(error.requestId).toBe("request-123");
        expect(error.retryAfterMs).toBe(1_000);
        expect(error.body?.futureErrorField).toBe("preserved");
      }
    }
  });

  test("rejects insecure or malformed configuration before network access", () => {
    expect(
      () => new ConductorClient({ apiKey: API_KEY, baseUrl: "http://example.com" }),
    ).toThrow(ConductorConfigurationError);
    expect(
      () =>
        new ConductorClient({
          apiKey: API_KEY,
          baseUrl: "http://example.com",
          allowInsecureHttpForTests: true,
        }),
    ).toThrow(ConductorConfigurationError);
    expect(
      () => new ConductorClient({ apiKey: "", baseUrl: "https://example.com" }),
    ).toThrow(ConductorConfigurationError);
    expect(
      () =>
        new ConductorClient({
          apiKey: API_KEY,
          baseUrl: "https://example.com/v0",
        }),
    ).toThrow(ConductorConfigurationError);
  });
});

function responseWithText(text: () => Promise<string>, init?: ResponseInit): Response {
  const response = new Response(null, init);
  Object.defineProperty(response, "text", { value: text });
  return response;
}
