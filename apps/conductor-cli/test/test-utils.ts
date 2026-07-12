import { prepareConductorRequest } from "@conductor-apps/conductor-client";
import type { CloudClient, CloudClientFactory } from "../src/cloud.ts";
import { runCli } from "../src/program.ts";
import type { CliIo } from "../src/types.ts";

type Hook<T> = T extends (...arguments_: infer Arguments) => infer Result
  ? (...arguments_: Arguments) => Result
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
  return {
    identity: {
      get: hooks.identityGet ?? (async () => ({ userId: "user_test" })),
    },
    projects: {
      list: hooks.projectsList ?? (async () => page([])),
      get: hooks.projectGet ?? (async ({ projectId }) => ({ id: projectId })),
    },
    workspaces: {
      list: hooks.workspacesList ?? (async () => page([])),
      create:
        hooks.workspaceCreate ??
        (async () => ({
          workspaceId: "workspace_test",
          sessionId: "session_test",
          deepLink: "conductor://workspace/workspace_test",
        })),
      get: hooks.workspaceGet ?? (async ({ workspaceId }) => ({ id: workspaceId })),
      rename:
        hooks.workspaceRename ??
        (async ({ workspaceId, name }) => ({ id: workspaceId, name })),
      archive:
        hooks.workspaceArchive ??
        (async ({ workspaceId }) => ({ workspaceId, status: "archived" })),
      status:
        hooks.workspaceStatus ??
        (async ({ workspaceId }) => ({ workspaceId, status: "ready" })),
    },
    sessions: {
      list: hooks.sessionsList ?? (async () => page([])),
      create:
        hooks.sessionCreate ??
        (async ({ workspaceId, sessionId, name, agent }) => ({
          id: sessionId ?? "session_test",
          workspaceId,
          name,
          agent,
        })),
      get: hooks.sessionGet ?? (async ({ sessionId }) => ({ id: sessionId })),
      rename:
        hooks.sessionRename ?? (async ({ sessionId, name }) => ({ id: sessionId, name })),
      status:
        hooks.sessionStatus ?? (async ({ sessionId }) => ({ sessionId, status: "idle" })),
      cancel:
        hooks.sessionCancel ??
        (async ({ sessionId }) => ({ sessionId, status: "canceled" })),
    },
    messages: {
      list: hooks.messagesList ?? (async () => page([])),
      create:
        hooks.messageCreate ??
        (async ({ messageId }) => ({ messageId, state: "queued" })),
      get: hooks.messageGet ?? (async ({ messageId }) => ({ id: messageId })),
    },
    transcripts: {
      query:
        hooks.transcriptQuery ??
        (async () => ({ columns: [], rows: [], rowCount: 0, truncated: false })),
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
    stdin: new Blob([options.stdin ?? ""]).stream(),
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
