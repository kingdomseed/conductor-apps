import { conductorOperations } from "../../packages/conductor-client/src/index.ts";

type FakeApi = {
  readonly baseUrl: string;
  readonly requests: readonly string[];
  readonly retryCounts: ReadonlyMap<string, number>;
  stop(): void;
};

type MutableState = {
  workspaceName: string;
  sessionName: string;
  nextWorkspace: number;
  nextSession: number;
  messages: Array<Record<string, unknown>>;
  requests: string[];
  retryCounts: Map<string, number>;
};

const now = "2026-07-12T12:00:00.000Z";
export const TERMINAL_CONTROL_PROJECT_ID = "terminal_control";
export const TERMINAL_CONTROL_PROJECT_NAME =
  "visible-before\u001b]52;c;YXR0YWNr\u0007visible-after\nforged-row";
export const TERMINAL_CONTROL_ERROR_ID = "terminal_error";
export const TERMINAL_CONTROL_ERROR_MESSAGE =
  "failure-before\u001b]52;c;YXR0YWNr\u0007failure-after\nforged-error";

export function startFakeApi(): FakeApi {
  const state: MutableState = {
    workspaceName: "quality-workspace",
    sessionName: "quality-session",
    nextWorkspace: 2,
    nextSession: 2,
    messages: [
      message("message_0", "session_123", 0, "user", "baseline"),
      message("message_123", "session_123", 1, "user", "example"),
    ],
    requests: [],
    retryCounts: new Map(),
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => route(request, state),
  });
  return {
    baseUrl: server.url.origin,
    requests: state.requests,
    retryCounts: state.retryCounts,
    stop: () => server.stop(true),
  };
}

async function route(request: Request, state: MutableState): Promise<Response> {
  const url = new URL(request.url);
  state.requests.push(`${request.method} ${url.pathname}${url.search}`);
  if (request.method === "GET" && url.pathname === "/v0/openapi.json") {
    return json(openApiDocument());
  }
  if (request.headers.get("authorization") !== "Bearer fake-conductor-key") {
    return apiError(401, "UNAUTHORIZED", "Authentication failed.");
  }
  if (request.headers.get("x-conductor-session-id") !== "quality-session-id") {
    return apiError(403, "SESSION_HEADER_MISSING", "Session header missing.");
  }
  const special = await specialResponse(url, state);
  if (special !== undefined) {
    return special;
  }

  if (request.method === "GET" && url.pathname === "/me") {
    return json({
      userId: "user_123",
      email: "quality@example.invalid",
      organizationId: "organization_123",
      authMethod: "api-key",
      apiKey: { id: "key_123" },
      preserved: "identity-extension",
    });
  }
  if (request.method === "GET" && url.pathname === "/v0/projects") {
    return json(page([project()]));
  }
  if (request.method === "GET" && url.pathname === "/v0/projects/project_123") {
    return json(project());
  }
  if (
    request.method === "GET" &&
    url.pathname === "/v0/projects/project_123/workspaces"
  ) {
    return json(page([workspace("workspace_123", state.workspaceName)]));
  }
  if (request.method === "POST" && url.pathname === "/v0/workspaces") {
    const workspaceId = `workspace_${state.nextWorkspace++}`;
    const sessionId = `session_${state.nextSession++}`;
    return json({ workspaceId, sessionId, deepLink: deepLink(workspaceId) });
  }

  const workspaceMatch = url.pathname.match(/^\/v0\/workspaces\/([^/]+)(.*)$/);
  if (workspaceMatch) {
    const workspaceId = workspaceMatch[1] ?? "workspace_123";
    const suffix = workspaceMatch[2] ?? "";
    if (request.method === "GET" && suffix === "") {
      return json(workspace(workspaceId, state.workspaceName));
    }
    if (request.method === "POST" && suffix === "/rename") {
      const body = await bodyRecord(request);
      state.workspaceName = stringField(body, "name") ?? state.workspaceName;
      return json(workspace(workspaceId, state.workspaceName));
    }
    if (request.method === "POST" && suffix === "/archive") {
      return json({ workspaceId, status: "archived" });
    }
    if (request.method === "GET" && suffix === "/status") {
      return json({ workspaceId, status: "ready", lifecycleStep: null, updatedAt: now });
    }
    if (request.method === "GET" && suffix === "/sessions") {
      return json(page([session("session_123", state.sessionName)]));
    }
  }

  if (request.method === "POST" && url.pathname === "/v0/sessions") {
    const body = await bodyRecord(request);
    if (stringField(body, "name") === "mutation_503") {
      state.retryCounts.set(
        "mutation_503",
        (state.retryCounts.get("mutation_503") ?? 0) + 1,
      );
      return apiError(503, "TEMPORARY", "Mutation must not retry.", true);
    }
    const id = stringField(body, "sessionId") ?? `session_${state.nextSession++}`;
    return json(session(id, stringField(body, "name") ?? "created-session"));
  }
  const sessionMatch = url.pathname.match(/^\/v0\/sessions\/([^/]+)(.*)$/);
  if (sessionMatch) {
    const sessionId = sessionMatch[1] ?? "session_123";
    const suffix = sessionMatch[2] ?? "";
    if (request.method === "GET" && suffix === "") {
      return json(session(sessionId, state.sessionName));
    }
    if (request.method === "POST" && suffix === "/rename") {
      const body = await bodyRecord(request);
      state.sessionName = stringField(body, "name") ?? state.sessionName;
      return json(session(sessionId, state.sessionName));
    }
    if (request.method === "GET" && suffix === "/status") {
      return json({
        workspaceId: "workspace_123",
        sessionId,
        status: "idle",
        updatedAt: now,
      });
    }
    if (request.method === "POST" && suffix === "/cancel") {
      return json({
        workspaceId: "workspace_123",
        sessionId,
        status: "idle",
        canceledQueuedMessages: 1,
      });
    }
    if (request.method === "GET" && suffix === "/messages") {
      const after = url.searchParams.get("after");
      const index = after
        ? state.messages.findIndex(
            (candidate) => transcriptMessageId(candidate) === after,
          )
        : -1;
      return json(page(state.messages.slice(index + 1)));
    }
    if (request.method === "POST" && suffix === "/messages") {
      const body = await bodyRecord(request);
      const messageId = stringField(body, "messageId") ?? "message_created";
      const nextIndex = state.messages.length;
      state.messages.push(
        message(`event_${nextIndex}`, sessionId, nextIndex, "userMessage", {
          id: messageId,
          text: stringField(body, "message"),
        }),
      );
      state.messages.push(
        message(`answer_${nextIndex}`, sessionId, nextIndex + 1, "agent", {
          userMessageId: messageId,
          rawPayload: {
            event: {
              item: {
                type: "agentMessage",
                phase: "final_answer",
                text: "fake final answer",
              },
            },
          },
        }),
      );
      return json({ messageId, state: "queued" });
    }
  }

  const messageMatch = url.pathname.match(/^\/v0\/messages\/([^/]+)$/);
  if (request.method === "GET" && messageMatch) {
    const messageId = messageMatch[1] ?? "message_0";
    const found = state.messages.find(
      (candidate) => transcriptMessageId(candidate) === messageId,
    );
    return found ? json(found) : apiError(404, "NOT_FOUND", "Message not found.");
  }
  if (request.method === "POST" && url.pathname === "/v0/sql") {
    const body = await bodyRecord(request);
    const query = stringField(body, "query");
    if (query === undefined || !isBoundedTranscriptQuery(query)) {
      return apiError(
        400,
        "INVALID_TRANSCRIPT_QUERY",
        "Fake transcript SQL must be a bounded read-only query over session_transcripts_view.",
      );
    }
    return json({
      rows: [{ result: "ok", preserved: true }],
      rowCount: 1,
      truncated: false,
    });
  }
  return apiError(404, "NOT_FOUND", "Route not found.");
}

function transcriptMessageId(message: Record<string, unknown>): string | undefined {
  if (message.type === "userMessage" && isRecord(message.content)) {
    return stringField(message.content, "id");
  }
  return stringField(message, "id");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedTranscriptQuery(query: string): boolean {
  const normalized = query.trim();
  if (!/^select\b/i.test(normalized) || normalized.includes(";")) {
    return false;
  }
  const relations = [
    ...normalized.matchAll(/\b(?:from|join)\s+([A-Za-z_][A-Za-z0-9_.]*)/gi),
  ].map((match) => match[1]?.toLowerCase());
  if (
    relations.length === 0 ||
    relations.some((relation) => relation !== "session_transcripts_view")
  ) {
    return false;
  }
  const limit = /\blimit\s+([0-9]+)\b/i.exec(normalized)?.[1];
  if (limit === undefined) {
    return false;
  }
  const count = Number(limit);
  return Number.isSafeInteger(count) && count > 0 && count <= 500;
}

async function specialResponse(
  url: URL,
  state: MutableState,
): Promise<Response | undefined> {
  const id = url.pathname.split("/").at(-1);
  const statusById: Readonly<Record<string, number>> = {
    auth_401: 401,
    auth_403: 403,
    missing_404: 404,
    conflict_409: 409,
    limited_429: 429,
    server_502: 502,
    server_504: 504,
  };
  const status = id === undefined ? undefined : statusById[id];
  if (status !== undefined) {
    return apiError(status, `FAKE_${status}`, `Fake HTTP ${status}.`, status === 429);
  }
  if (id === "malformed") {
    return new Response("{invalid", { headers: { "content-type": "application/json" } });
  }
  if (id === "schema_drift") {
    return json({ id: "schema_drift" });
  }
  if (id === TERMINAL_CONTROL_PROJECT_ID) {
    return json({ ...project(), id, name: TERMINAL_CONTROL_PROJECT_NAME });
  }
  if (id === TERMINAL_CONTROL_ERROR_ID) {
    return apiError(400, "TERMINAL_ERROR", TERMINAL_CONTROL_ERROR_MESSAGE);
  }
  if (id?.startsWith("retry_") === true) {
    const retryStatus = Number(id.slice("retry_".length));
    if (![429, 502, 503, 504].includes(retryStatus)) {
      return undefined;
    }
    const count = (state.retryCounts.get(id) ?? 0) + 1;
    state.retryCounts.set(id, count);
    return count < 3
      ? apiError(
          retryStatus,
          "TEMPORARY",
          "Retry me.",
          true,
          retryStatus === 429 ? "0.05" : undefined,
        )
      : json(project());
  }
  if (id === "slow_timeout") {
    await Bun.sleep(200);
    return json(project());
  }
  return undefined;
}

function project(): Record<string, unknown> {
  return {
    id: "project_123",
    name: "Quality Project",
    gitRemote: "https://example.invalid/repository.git",
    preserved: "project-extension",
  };
}

function workspace(id: string, name: string): Record<string, unknown> {
  return {
    id,
    name,
    createdAt: now,
    deepLink: deepLink(id),
    creatorId: "user_123",
    lastActivityAt: now,
  };
}

function session(id: string, name: string): Record<string, unknown> {
  return {
    id,
    name,
    model: "fake-model",
    resolvedModel: "fake-model",
    deepLink: deepLink(id),
  };
}

function message(
  id: string,
  sessionId: string,
  sessionIndex: number,
  type: string,
  content: unknown,
): Record<string, unknown> {
  return { id, sessionId, sessionIndex, type, content, receivedAt: now };
}

function page(data: readonly unknown[]): Record<string, unknown> {
  return { data, offset: 0, hasMore: false };
}

function deepLink(id: string): string {
  return `https://conductor.build/${id}`;
}

async function bodyRecord(request: Request): Promise<Record<string, unknown>> {
  const value: unknown = await request.json();
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  const candidate = value[key];
  return typeof candidate === "string" ? candidate : undefined;
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, {
    status,
    headers: { "x-conductor-request-id": "request_fake" },
  });
}

function apiError(
  status: number,
  code: string,
  userMessage: string,
  retryable = false,
  retryAfter?: string,
): Response {
  return Response.json(
    { userMessage, code, retryable, debugMessage: "fake diagnostic" },
    {
      status,
      headers: {
        ...(retryAfter === undefined ? {} : { "retry-after": retryAfter }),
        "x-conductor-request-id": "request_fake",
      },
    },
  );
}

function openApiDocument(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const operation of Object.values(conductorOperations)) {
    const pathItem = paths[operation.pathTemplate] ?? {};
    pathItem[operation.method.toLowerCase()] = { operationId: operation.operationId };
    paths[operation.pathTemplate] = pathItem;
  }
  return {
    openapi: "3.1.0",
    info: { title: "Fake Conductor Cloud", version: "0.0.0-test" },
    paths,
  };
}
