import type {
  ConductorRequest,
  FakeSessionStatus,
  FakeTranscriptMessage,
  FakeWorkspaceStatus,
  HarnessIdentity,
  JsonRecord,
  ScenarioScript,
} from "./types.ts";

function asJsonRecord(value: unknown): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a JSON object.");
  }
  return Object.fromEntries(Object.entries(value));
}

export type FakeConductor = {
  baseUrl: string;
  requests: ConductorRequest[];
  stop: () => void;
  setScript: (script: ScenarioScript) => void;
  setTranscript: (messages: FakeTranscriptMessage[]) => void;
  appendTranscript: (message: FakeTranscriptMessage) => void;
  pushSessionStatus: (status: FakeSessionStatus) => void;
  messageCount: () => number;
};

/**
 * Local Conductor API double: /me, workspaces, session status/messages.
 */
export function startFakeConductor(identity: HarnessIdentity): FakeConductor {
  const requests: ConductorRequest[] = [];
  let script: ScenarioScript = {};
  let workspaceStatusIndex = 0;
  let sessionStatusIndex = 0;
  let transcriptReadIndex = 0;
  let transcript: FakeTranscriptMessage[] = [];
  const sessionStatusQueue: FakeSessionStatus[] = [];
  let createdMessages = 0;
  let createMessageIndex = 0;

  const server = Bun.serve({
    port: 0,
    async fetch(request): Promise<Response> {
      const auth = request.headers.get("authorization");
      if (auth !== "Bearer test-api-key") {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }

      const url = new URL(request.url);
      const body =
        request.method === "POST" || request.method === "PUT"
          ? asJsonRecord(await request.json())
          : null;
      requests.push({ method: request.method, path: url.pathname, body });

      if (request.method === "GET" && url.pathname === "/me") {
        return Response.json({
          userId: identity.ownerConductorUserId,
          email: null,
          organizationId: null,
          authMethod: "api-key",
        });
      }

      if (request.method === "POST" && url.pathname === "/v0/workspaces") {
        if (script.createWorkspaceGate !== undefined) {
          await script.createWorkspaceGate.wait();
        }
        if (script.createDelayMs !== undefined && script.createDelayMs > 0) {
          await Bun.sleep(script.createDelayMs);
        }
        return Response.json(
          {
            workspaceId: identity.workspaceId,
            sessionId: identity.sessionId,
            deepLink: identity.deepLink,
          },
          { status: 201 },
        );
      }

      if (
        request.method === "GET" &&
        url.pathname === `/v0/workspaces/${identity.workspaceId}`
      ) {
        return Response.json({
          id: identity.workspaceId,
          deepLink: identity.deepLink,
        });
      }

      if (
        request.method === "GET" &&
        url.pathname === `/v0/workspaces/${identity.workspaceId}/status`
      ) {
        const statuses = script.workspaceStatuses ?? defaultReadyStatuses(identity);
        const readyAfter = script.readyAfterStatusReads ?? 0;
        if (workspaceStatusIndex < readyAfter) {
          workspaceStatusIndex += 1;
          return Response.json(initializingStatus(identity));
        }
        const index = Math.min(workspaceStatusIndex, statuses.length - 1);
        workspaceStatusIndex += 1;
        const status = statuses[index];
        if (status === undefined) {
          return Response.json(initializingStatus(identity));
        }
        return Response.json(status);
      }

      if (
        request.method === "POST" &&
        url.pathname === `/v0/sessions/${identity.sessionId}/messages`
      ) {
        if (script.createMessageGate !== undefined) {
          await script.createMessageGate.wait();
        }
        const status =
          script.createMessageStatuses?.[
            Math.min(
              createMessageIndex,
              Math.max((script.createMessageStatuses?.length ?? 1) - 1, 0),
            )
          ] ?? 201;
        createMessageIndex += 1;
        if (status < 200 || status >= 300) {
          return Response.json({ error: "scripted create-message failure" }, { status });
        }
        createdMessages += 1;
        return Response.json({ messageId: body?.messageId, state: "sent" }, { status });
      }

      if (
        request.method === "GET" &&
        url.pathname === `/v0/sessions/${identity.sessionId}/status`
      ) {
        if (script.getSessionStatusGate !== undefined) {
          await script.getSessionStatusGate.wait();
        }
        if (sessionStatusQueue.length > 0) {
          const next = sessionStatusQueue.shift();
          if (next !== undefined) {
            return Response.json(next);
          }
        }
        const statuses = script.sessionStatuses ?? [idleSessionStatus(identity)];
        const index = Math.min(sessionStatusIndex, statuses.length - 1);
        sessionStatusIndex += 1;
        const status = statuses[index];
        if (status === undefined) {
          return Response.json(idleSessionStatus(identity));
        }
        return Response.json(status);
      }

      if (
        request.method === "GET" &&
        url.pathname === `/v0/sessions/${identity.sessionId}/messages`
      ) {
        if (script.listSessionMessagesGate !== undefined) {
          await script.listSessionMessagesGate.wait();
        }
        if (script.driftedTranscript === true) {
          return Response.json({
            data: [
              {
                id: "drifted",
                sessionId: identity.sessionId,
                sessionIndex: 1,
                type: "agent",
                content: {
                  unexpectedShape: true,
                  rawPayload: { broken: true },
                },
                receivedAt: new Date().toISOString(),
              },
            ],
            hasMore: false,
          });
        }

        const pageSnapshots = script.transcriptPageSnapshots;
        if (pageSnapshots !== undefined) {
          const page = pageSnapshots[
            Math.min(transcriptReadIndex, pageSnapshots.length - 1)
          ] ?? { data: [], hasMore: false };
          transcriptReadIndex += 1;
          return Response.json(page);
        }

        const snapshots = script.transcriptSnapshots;
        if (snapshots !== undefined) {
          const snapshot =
            snapshots[Math.min(transcriptReadIndex, snapshots.length - 1)] ?? [];
          transcriptReadIndex += 1;
          return Response.json({ data: snapshot, hasMore: false });
        }

        const fromScript = script.transcript ?? transcript;
        return Response.json({ data: fromScript, hasMore: false });
      }

      return Response.json({ error: "not found" }, { status: 404 });
    },
  });

  const port = server.port;
  if (port === undefined) {
    server.stop(true);
    throw new Error("Fake Conductor did not bind a port.");
  }

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    stop: () => {
      server.stop(true);
    },
    setScript: (next) => {
      script = next;
      workspaceStatusIndex = 0;
      sessionStatusIndex = 0;
      transcriptReadIndex = 0;
      createMessageIndex = 0;
      if (next.transcript !== undefined) {
        transcript = [...next.transcript];
      }
    },
    setTranscript: (messages) => {
      transcript = [...messages];
      const {
        transcriptPageSnapshots: _ignoredPages,
        transcriptSnapshots: _ignored,
        ...rest
      } = script;
      script = { ...rest, transcript: messages };
    },
    appendTranscript: (message) => {
      transcript = [...transcript, message];
      const {
        transcriptPageSnapshots: _ignoredPages,
        transcriptSnapshots: _ignored,
        ...rest
      } = script;
      script = { ...rest, transcript };
    },
    pushSessionStatus: (status) => {
      sessionStatusQueue.push(status);
    },
    messageCount: () => createdMessages,
  };
}

function initializingStatus(identity: HarnessIdentity): FakeWorkspaceStatus {
  return {
    workspaceId: identity.workspaceId,
    status: "initializing",
    lifecycleStep: "preparing",
    updatedAt: new Date().toISOString(),
    errorMessage: null,
  };
}

function defaultReadyStatuses(identity: HarnessIdentity): FakeWorkspaceStatus[] {
  return [
    {
      workspaceId: identity.workspaceId,
      status: "ready",
      lifecycleStep: null,
      updatedAt: new Date().toISOString(),
      errorMessage: null,
    },
  ];
}

function idleSessionStatus(identity: HarnessIdentity): FakeSessionStatus {
  return {
    workspaceId: identity.workspaceId,
    sessionId: identity.sessionId,
    status: "idle",
    updatedAt: new Date().toISOString(),
    errorMessage: null,
    lastError: null,
  };
}
