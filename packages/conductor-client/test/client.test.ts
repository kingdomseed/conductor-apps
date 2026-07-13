import { afterAll, describe, expect, test } from "bun:test";
import {
  ConductorApiError,
  ConductorClient,
  ConductorSchemaError,
  messageIdSchema,
  sessionIdSchema,
  workspaceIdSchema,
} from "../src/index.ts";
import {
  conductorProjectsPageSchema,
  conductorSessionMessagesPageSchema,
  conductorSessionsPageSchema,
  conductorWorkspacesPageSchema,
} from "../src/schemas.ts";

const API_KEY = "test-conductor-api-key";
const SESSION_ID = sessionIdSchema.parse("sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
const WORKSPACE_ID = workspaceIdSchema.parse("ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");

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

  test("only transcript pages tolerate an omitted offset", () => {
    const input = { data: [], hasMore: false, future: true };
    expect(conductorSessionMessagesPageSchema.parse(input)).toEqual(input);
    for (const schema of [
      conductorProjectsPageSchema,
      conductorWorkspacesPageSchema,
      conductorSessionsPageSchema,
    ]) {
      expect(schema.safeParse(input).success).toBeFalse();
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

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const identity = await client.identity.get();
    expect(identity).toEqual({
      userId: "user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      email: "owner@example.com",
      organizationId: "org-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      authMethod: "api-key",
      apiKey: { id: "key-1" },
      unexpected: true,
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

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const workspace = await client.workspaces.create({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
    expect(captured).toEqual({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
    expect(workspace.sessionId).toBe(SESSION_ID);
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

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    await client.workspaces.create({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      branch: "jason/feature",
    });
    expect(captured).toEqual({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      branch: "jason/feature",
    });
  });

  test("listSessionMessages paginates until hasMore is false", async () => {
    const requestedOffsets: number[] = [];
    const double = startDouble({
      "GET /v0/sessions/sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/messages": (
        _request,
        url,
      ) => {
        const offset = Number(url.searchParams.get("offset") ?? "0");
        requestedOffsets.push(offset);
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
          hasMore: false,
        });
      },
    });
    doubles.push(double.stop);

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const messages = await client.messages.listAll({
      sessionId: SESSION_ID,
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]?.sessionIndex).toBe(0);
    expect(messages[1]?.sessionIndex).toBe(1);
    expect(requestedOffsets).toEqual([0, 1]);
  });

  test("listAll reports malformed pagination as a structured schema error", async () => {
    const double = startDouble({
      "GET /v0/sessions/sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/messages": () =>
        json({ data: [], offset: 0, hasMore: true }),
    });
    doubles.push(double.stop);
    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });

    try {
      await client.messages.listAll({ sessionId: SESSION_ID });
      throw new Error("expected ConductorSchemaError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorSchemaError);
      if (error instanceof ConductorSchemaError) {
        expect(error.operationId).toBe("session.messages.list");
        expect(error.issues).toContain("data: received an empty page with hasMore=true");
      }
    }
  });

  test("schema drift fails loud with ConductorSchemaError", async () => {
    const double = startDouble({
      "GET /me": () => json({ email: "missing-required-fields@example.com" }),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    try {
      await client.identity.get();
      throw new Error("expected ConductorSchemaError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorSchemaError);
      if (error instanceof ConductorSchemaError) {
        expect(error.operationId).toBe("me.get");
        expect(error.message).toContain("userId");
      }
    }
  });

  test("non-OK HTTP status becomes ConductorApiError", async () => {
    const double = startDouble({
      "GET /v0/workspaces/ws-missing/status": () => json({ error: "gone" }, 404),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    try {
      await client.workspaces.status({ workspaceId: "ws-missing" });
      throw new Error("expected ConductorApiError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorApiError);
      if (error instanceof ConductorApiError) {
        expect(error.status).toBe(404);
        expect(error.operationId).toBe("workspace.status.get");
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
      allowInsecureHttpForTests: true,
      requestTimeoutMs: 50,
    });
    try {
      await client.identity.get();
      throw new Error("expected ConductorApiError");
    } catch (error) {
      expect(error).toBeInstanceOf(ConductorApiError);
      if (error instanceof ConductorApiError) {
        expect(error.status).toBeNull();
        expect(error.operationId).toBe("me.get");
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

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const workspace = await client.workspaces.get({
      workspaceId: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
    expect(workspace).toEqual({
      id: WORKSPACE_ID,
      name: "ignored",
      createdAt: "2026-07-10T00:00:00.000Z",
      deepLink: "conductor://workspace/ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
  });

  test("workspace responses preserve nullable or missing names and unknown fields", async () => {
    const double = startDouble({
      "GET /v0/projects/proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/workspaces": () =>
        json({
          data: [
            {
              id: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
              name: null,
              createdAt: "2026-07-10T00:00:00.000Z",
              deepLink: "conductor://workspace/ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
              futureField: { preserved: true },
            },
            {
              id: "ws-bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
              createdAt: "2026-07-10T00:00:01.000Z",
              deepLink: "conductor://workspace/ws-bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee",
            },
          ],
          offset: 0,
          hasMore: false,
        }),
    });
    doubles.push(double.stop);

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const page = await client.workspaces.list({
      projectId: "proj-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });

    expect(page.data[0]?.name).toBeNull();
    expect(page.data[0]?.futureField).toEqual({ preserved: true });
    expect(page.data[1]?.name).toBeUndefined();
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

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const workspace = await client.workspaces.rename({
      workspaceId: "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      name: "linear/yokohama",
    });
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

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const message = await client.messages.create({
      sessionId: "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      messageId: "msg-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      message: "hello",
    });
    expect(message.state).toBe("queued");

    const status = await client.sessions.status({
      sessionId: "sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });
    expect(status.status).toBe("working");
    expect(status.errorMessage).toBeUndefined();
    expect(status.lastError).toBeUndefined();
  });

  test("getMessage reads the preallocated message id", async () => {
    const messageId = messageIdSchema.parse("msg-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    const sessionId = sessionIdSchema.parse("sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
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

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const message = await client.messages.get({ messageId });
    expect(message.id).toBe(messageId);
    expect(message.sessionId).toBe(sessionId);
  });

  test("cancelSession posts no body and validates the cancellation result", async () => {
    const sessionId = sessionIdSchema.parse("sess-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    const workspaceId = workspaceIdSchema.parse(
      "ws-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
    let requestBody = "not-read";
    const double = startDouble({
      [`POST /v0/sessions/${sessionId}/cancel`]: async (request) => {
        requestBody = await request.text();
        return json({
          workspaceId,
          sessionId,
          status: "working",
          canceledQueuedMessages: 1,
        });
      },
    });
    doubles.push(double.stop);

    const client = new ConductorClient({
      apiKey: API_KEY,
      baseUrl: double.baseUrl,
      allowInsecureHttpForTests: true,
    });
    const result = await client.sessions.cancel({ sessionId });
    expect(requestBody).toBe("");
    expect(result).toEqual({
      workspaceId,
      sessionId,
      status: "working",
      canceledQueuedMessages: 1,
    });
  });
});
