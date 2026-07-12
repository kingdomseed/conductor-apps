import { afterAll, describe, expect, test } from "bun:test";
import {
  ConductorApiError,
  ConductorClient,
  ConductorSchemaError,
} from "../src/index.ts";

const API_KEY = "test-conductor-api-key";

type RouteHandler = (request: Request, url: URL) => Response | Promise<Response>;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function startDouble(routes: Record<string, RouteHandler>): {
  baseUrl: string;
  stop: () => void;
} {
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const key = `${request.method} ${url.pathname}`;
      const handler = routes[key];
      if (handler === undefined) {
        return json({ error: `unhandled ${key}` }, 404);
      }
      return handler(request, url);
    },
  });

  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    stop: () => {
      server.stop(true);
    },
  };
}

describe("ConductorClient", () => {
  const doubles: Array<() => void> = [];
  afterAll(() => {
    for (const stop of doubles) {
      stop();
    }
  });

  test("getIdentity happy path tolerates extra fields", async () => {
    const double = startDouble({
      "GET /me": () =>
        json({
          userId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          email: "owner@example.com",
          organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          authMethod: "api-key",
          apiKey: { id: "key-1" },
          unexpected: true,
        }),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    const identity = await client.getIdentity();
    expect(identity).toEqual({
      userId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      email: "owner@example.com",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      authMethod: "api-key",
    });
  });

  test("createWorkspace omits branch when absent and never sends name", async () => {
    let captured: unknown = null;
    const double = startDouble({
      "POST /v0/workspaces": async (request) => {
        captured = await request.json();
        return json(
          {
            workspaceId: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            sessionId: "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            deepLink: "conductor://workspace/ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          },
          201,
        );
      },
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    const workspace = await client.createWorkspace({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
    expect(captured).toEqual({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
    expect(workspace.sessionId).toBe("sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  });

  test("createWorkspace includes branch when provided", async () => {
    let captured: unknown = null;
    const double = startDouble({
      "POST /v0/workspaces": async (request) => {
        captured = await request.json();
        return json(
          {
            workspaceId: "ws-bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
            sessionId: "sess-bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
            deepLink: "conductor://workspace/ws-bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
          },
          201,
        );
      },
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    await client.createWorkspace({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      branch: "jason/feature",
    });
    expect(captured).toEqual({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      branch: "jason/feature",
    });
  });

  test("listSessionMessages paginates until hasMore is false", async () => {
    const double = startDouble({
      "GET /v0/sessions/sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/messages": (
        _request,
        url,
      ) => {
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 0) {
          return json({
            data: [
              {
                id: "msg-1",
                sessionId: "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
                sessionIndex: 0,
                type: "user",
                content: { text: "hi" },
                receivedAt: "2026-07-10T00:00:00.000Z",
              },
            ],
            offset: 0,
            hasMore: true,
          });
        }
        return json({
          data: [
            {
              id: "msg-2",
              sessionId: "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
              sessionIndex: 1,
              type: "agent",
              content: { text: "yo" },
              receivedAt: "2026-07-10T00:00:01.000Z",
            },
          ],
          offset: 1,
          hasMore: false,
        });
      },
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    const messages = await client.listSessionMessages(
      "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
    expect(messages).toHaveLength(2);
    expect(messages[0]?.sessionIndex).toBe(0);
    expect(messages[1]?.sessionIndex).toBe(1);
  });

  test("schema drift fails loud with ConductorSchemaError", async () => {
    const double = startDouble({
      "GET /me": () => json({ email: "missing-required-fields@example.com" }),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    try {
      await client.getIdentity();
      throw new Error("expected ConductorSchemaError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorSchemaError);
      if (error instanceof ConductorSchemaError) {
        expect(error.operation).toBe("Conductor identity read");
        expect(error.message).toContain("userId");
      }
    }
  });

  test("non-OK HTTP status becomes ConductorApiError", async () => {
    const double = startDouble({
      "GET /v0/workspaces/ws-missing/status": () => json({ error: "gone" }, 404),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    try {
      await client.getWorkspaceStatus("ws-missing");
      throw new Error("expected ConductorApiError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorApiError);
      if (error instanceof ConductorApiError) {
        expect(error.status).toBe(404);
        expect(error.operation).toBe("Conductor workspace status read");
      }
    }
  });

  test("request timeout becomes ConductorApiError", async () => {
    const double = startDouble({
      "GET /me": async () => {
        await Bun.sleep(5_000);
        return json({
          userId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          email: "owner@example.com",
          organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          authMethod: "api-key",
        });
      },
    });
    doubles.push(double.stop);

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      requestTimeoutMs: 50,
    });
    try {
      await client.getIdentity();
      throw new Error("expected ConductorApiError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorApiError);
      if (error instanceof ConductorApiError) {
        expect(error.status).toBeNull();
        expect(error.operation).toBe("Conductor identity read");
        expect(error.message).toContain("timed out after 50ms");
      }
    }
  });

  test("getWorkspace maps id to workspaceId", async () => {
    const double = startDouble({
      "GET /v0/workspaces/ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee": () =>
        json({
          id: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          name: "ignored",
          createdAt: "2026-07-10T00:00:00.000Z",
          deepLink: "conductor://workspace/ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        }),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    const workspace = await client.getWorkspace(
      "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
    expect(workspace).toEqual({
      workspaceId: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      name: "ignored",
      deepLink: "conductor://workspace/ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
  });

  test("renameWorkspace posts the new name and returns the reference", async () => {
    let captured: unknown = null;
    const double = startDouble({
      "POST /v0/workspaces/ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/rename": async (
        request,
      ) => {
        captured = await request.json();
        return json({
          id: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          name: "linear/yokohama",
          createdAt: "2026-07-10T00:00:00.000Z",
          deepLink: "conductor://workspace/ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        });
      },
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    const workspace = await client.renameWorkspace(
      "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      "linear/yokohama",
    );
    expect(captured).toEqual({ name: "linear/yokohama" });
    expect(workspace.name).toBe("linear/yokohama");
  });

  test("createMessage and getSessionStatus happy paths", async () => {
    const double = startDouble({
      "POST /v0/sessions/sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/messages": () =>
        json(
          { messageId: "msg-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", state: "queued" },
          201,
        ),
      "GET /v0/sessions/sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/status": () =>
        json({
          workspaceId: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          sessionId: "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          status: "working",
          updatedAt: "2026-07-10T00:00:00.000Z",
        }),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    const message = await client.createMessage({
      sessionId: "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      messageId: "msg-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      message: "hello",
    });
    expect(message.state).toBe("queued");

    const status = await client.getSessionStatus(
      "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
    expect(status.status).toBe("working");
    expect(status.errorMessage).toBeNull();
    expect(status.lastError).toBeNull();
  });

  test("getMessage reads the preallocated message id", async () => {
    const messageId = "msg-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const sessionId = "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const double = startDouble({
      [`GET /v0/messages/${messageId}`]: () =>
        json({
          id: messageId,
          sessionId,
          sessionIndex: 4,
          type: "user",
          content: { text: "hello" },
          receivedAt: "2026-07-10T00:00:00.000Z",
        }),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    const message = await client.getMessage(messageId);
    expect(message.id).toBe(messageId);
    expect(message.sessionId).toBe(sessionId);
  });

  test("cancelSession posts no body and validates the cancellation result", async () => {
    const sessionId = "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    let requestBody = "not-read";
    const double = startDouble({
      [`POST /v0/sessions/${sessionId}/cancel`]: async (request) => {
        requestBody = await request.text();
        return json({
          workspaceId: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          sessionId,
          status: "working",
          canceledQueuedMessages: 1,
        });
      },
    });
    doubles.push(double.stop);

    const client = new ConductorClient({ apiKey: API_KEY, baseUrl: double.baseUrl });
    const result = await client.cancelSession(sessionId);
    expect(requestBody).toBe("");
    expect(result).toEqual({
      workspaceId: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      sessionId,
      status: "working",
      canceledQueuedMessages: 1,
    });
  });
});
