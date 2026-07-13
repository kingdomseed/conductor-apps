import {
  conductorArchivedWorkspaceSchema,
  conductorCanceledSessionSchema,
  conductorCreatedWorkspaceSchema,
  conductorIdentitySchema,
  conductorMessageReceiptSchema,
  conductorProjectSchema,
  conductorProjectsPageSchema,
  conductorSessionMessagesPageSchema,
  conductorSessionSchema,
  conductorSessionStatusSchema,
  conductorSessionsPageSchema,
  conductorTranscriptMessageSchema,
  conductorTranscriptQueryResultSchema,
  conductorWorkspaceSchema,
  conductorWorkspaceStatusSchema,
  conductorWorkspacesPageSchema,
  prepareConductorRequest,
} from "@conductor-apps/conductor-client";
import type { CloudClient, CloudClientFactory } from "../src/cloud.ts";
import { runCli } from "../src/program.ts";
import type { CliIo } from "../src/types.ts";

type Hook<T> = T extends (...arguments_: infer Arguments) => unknown
  ? (...arguments_: Arguments) => Promise<unknown>
  : never;

export type FakeHooks = {
  identityGet?: Hook<CloudClient["identity"]["get"]>;
  projectsList?: Hook<CloudClient["projects"]["list"]>;
  projectGet?: Hook<CloudClient["projects"]["get"]>;
  workspacesList?: Hook<CloudClient["workspaces"]["list"]>;
  workspaceCreate?: Hook<CloudClient["workspaces"]["create"]>;
  workspaceGet?: Hook<CloudClient["workspaces"]["get"]>;
  workspaceRename?: Hook<CloudClient["workspaces"]["rename"]>;
  workspaceArchive?: Hook<CloudClient["workspaces"]["archive"]>;
  workspaceStatus?: Hook<CloudClient["workspaces"]["status"]>;
  sessionsList?: Hook<CloudClient["sessions"]["list"]>;
  sessionCreate?: Hook<CloudClient["sessions"]["create"]>;
  sessionGet?: Hook<CloudClient["sessions"]["get"]>;
  sessionRename?: Hook<CloudClient["sessions"]["rename"]>;
  sessionStatus?: Hook<CloudClient["sessions"]["status"]>;
  sessionCancel?: Hook<CloudClient["sessions"]["cancel"]>;
  messagesList?: Hook<CloudClient["messages"]["list"]>;
  messageCreate?: Hook<CloudClient["messages"]["create"]>;
  messageGet?: Hook<CloudClient["messages"]["get"]>;
  transcriptQuery?: Hook<CloudClient["transcripts"]["query"]>;
};

export function fakeCloudClient(hooks: FakeHooks = {}): CloudClient {
  const now = "2026-07-12T00:00:00Z";
  const messagesList: CloudClient["messages"]["list"] = async (input) =>
    conductorSessionMessagesPageSchema.parse(
      await (hooks.messagesList ?? (async () => page([])))(input),
    );
  return {
    identity: {
      get: async () =>
        conductorIdentitySchema.parse(
          await (
            hooks.identityGet ??
            (async () => ({ userId: "user_test", authMethod: "api-key" }))
          )(),
        ),
    },
    projects: {
      list: async (input) =>
        conductorProjectsPageSchema.parse(
          await (hooks.projectsList ?? (async () => page([])))(input),
        ),
      get: async (input) =>
        conductorProjectSchema.parse(
          await (
            hooks.projectGet ??
            (async ({ projectId }) => ({
              id: projectId,
              name: "Test project",
              gitRemote: "https://example.test/repository.git",
            }))
          )(input),
        ),
    },
    workspaces: {
      list: async (input) =>
        conductorWorkspacesPageSchema.parse(
          await (hooks.workspacesList ?? (async () => page([])))(input),
        ),
      create: async (input) =>
        conductorCreatedWorkspaceSchema.parse(
          await (
            hooks.workspaceCreate ??
            (async () => ({
              workspaceId: "workspace_test",
              sessionId: "session_test",
              deepLink: "conductor://workspace/workspace_test",
            }))
          )(input),
        ),
      get: async (input) =>
        conductorWorkspaceSchema.parse(
          await (
            hooks.workspaceGet ??
            (async ({ workspaceId }) => ({
              id: workspaceId,
              name: "Test workspace",
              createdAt: now,
              deepLink: `conductor://workspace/${workspaceId}`,
            }))
          )(input),
        ),
      rename: async (input) =>
        conductorWorkspaceSchema.parse(
          await (
            hooks.workspaceRename ??
            (async ({ workspaceId, name }) => ({
              id: workspaceId,
              name,
              createdAt: now,
              deepLink: `conductor://workspace/${workspaceId}`,
            }))
          )(input),
        ),
      archive: async (input) =>
        conductorArchivedWorkspaceSchema.parse(
          await (
            hooks.workspaceArchive ??
            (async ({ workspaceId }) => ({ workspaceId, status: "archived" }))
          )(input),
        ),
      status: async (input) =>
        conductorWorkspaceStatusSchema.parse(
          await (
            hooks.workspaceStatus ??
            (async ({ workspaceId }) => ({
              workspaceId,
              status: "ready",
              updatedAt: now,
            }))
          )(input),
        ),
    },
    sessions: {
      list: async (input) =>
        conductorSessionsPageSchema.parse(
          await (hooks.sessionsList ?? (async () => page([])))(input),
        ),
      create: async (input) =>
        conductorSessionSchema.parse(
          await (
            hooks.sessionCreate ??
            (async ({ sessionId, name }) => ({
              id: sessionId ?? "session_test",
              name,
              deepLink: "conductor://session/session_test",
            }))
          )(input),
        ),
      get: async (input) =>
        conductorSessionSchema.parse(
          await (
            hooks.sessionGet ??
            (async ({ sessionId }) => ({
              id: sessionId,
              deepLink: `conductor://session/${sessionId}`,
            }))
          )(input),
        ),
      rename: async (input) =>
        conductorSessionSchema.parse(
          await (
            hooks.sessionRename ??
            (async ({ sessionId, name }) => ({
              id: sessionId,
              name,
              deepLink: `conductor://session/${sessionId}`,
            }))
          )(input),
        ),
      status: async (input) =>
        conductorSessionStatusSchema.parse(
          await (
            hooks.sessionStatus ??
            (async ({ sessionId }) => ({
              workspaceId: "workspace_test",
              sessionId,
              status: "idle",
              updatedAt: now,
            }))
          )(input),
        ),
      cancel: async (input) =>
        conductorCanceledSessionSchema.parse(
          await (
            hooks.sessionCancel ??
            (async ({ sessionId }) => ({
              workspaceId: "workspace_test",
              sessionId,
              status: "idle",
              canceledQueuedMessages: 0,
            }))
          )(input),
        ),
    },
    messages: {
      list: messagesList,
      listAll: async ({ sessionId, limit }) => {
        const messages: Awaited<ReturnType<CloudClient["messages"]["listAll"]>> = [];
        const pageLimit = limit ?? 100;
        let offset = 0;
        for (let pageIndex = 0; pageIndex < 1_000; pageIndex += 1) {
          const response = await messagesList({
            sessionId,
            limit: pageLimit,
            offset,
          });
          messages.push(...response.data);
          if (!response.hasMore) {
            return messages;
          }
          if (response.data.length === 0) {
            throw new Error("session.messages.list returned an empty non-terminal page.");
          }
          offset += response.data.length;
        }
        throw new Error("session.messages.list exceeded 1000 pages.");
      },
      create: async (input) =>
        conductorMessageReceiptSchema.parse(
          await (
            hooks.messageCreate ??
            (async ({ messageId }) => ({
              messageId: messageId ?? "message_test",
              state: "queued",
            }))
          )(input),
        ),
      get: async (input) =>
        conductorTranscriptMessageSchema.parse(
          await (
            hooks.messageGet ??
            (async ({ messageId }) => ({
              id: messageId,
              sessionId: "session_test",
              sessionIndex: 0,
              type: "user",
              content: "test",
              receivedAt: now,
            }))
          )(input),
        ),
    },
    transcripts: {
      query: async (input) =>
        conductorTranscriptQueryResultSchema.parse(
          await (
            hooks.transcriptQuery ??
            (async () => ({ rows: [], rowCount: 0, truncated: false }))
          )(input),
        ),
    },
    prepare: prepareConductorRequest,
  };
}

export function page(data: unknown[], offset = 0, hasMore = false): unknown {
  return { data, offset, hasMore };
}

export type TestRunOptions = {
  client?: CloudClient;
  remote?: boolean;
  stdin?: string;
  stdinStream?: ReadableStream<Uint8Array>;
  signal?: AbortSignal;
  sleep?: CliIo["sleep"];
  now?: () => number;
  env?: Readonly<Record<string, string | undefined>>;
};

export async function runForTest(
  argv: readonly string[],
  options: TestRunOptions = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  let clock = 0;
  const io: CliIo = {
    env: options.env ?? { CONDUCTOR_API_KEY: "test_api_key" },
    stdin: options.stdinStream ?? new Blob([options.stdin ?? ""]).stream(),
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    now: options.now ?? (() => clock),
    sleep:
      options.sleep ??
      (async (milliseconds) => {
        clock += milliseconds;
      }),
  };
  const client = options.client ?? fakeCloudClient();
  const clientFactory: CloudClientFactory = () => client;
  const runOptions = {
    io,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.remote === true ? {} : { clientFactory }),
  };
  const exitCode = await runCli(argv, runOptions);
  return { exitCode, stdout, stderr };
}

export function parseEnvelope(output: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(output);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Expected a JSON object envelope.");
  }
  return Object.fromEntries(Object.entries(parsed));
}
