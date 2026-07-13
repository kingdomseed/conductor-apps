import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConductorApiError, sessionIdSchema } from "@conductor-apps/conductor-client";
import { commandContracts } from "../src/registry.ts";
import { fakeCloudClient, page, parseEnvelope, runForTest } from "./test-utils.ts";

const maliciousDryRunValue = '<script data-secret="lane-c">alert(1)</script>';

function helpFromEnvelope(output: string): string {
  const data = parseEnvelope(output).data;
  if (
    typeof data !== "object" ||
    data === null ||
    Array.isArray(data) ||
    !("help" in data) ||
    typeof data.help !== "string"
  ) {
    throw new Error("Expected a help string in the CLI envelope.");
  }
  return data.help;
}
const mutationDryRuns: readonly (readonly string[])[] = [
  ["workspaces", "create", "--project", maliciousDryRunValue, "--dry-run"],
  [
    "workspaces",
    "rename",
    maliciousDryRunValue,
    "--name",
    maliciousDryRunValue,
    "--dry-run",
  ],
  ["workspaces", "archive", maliciousDryRunValue, "--dry-run"],
  [
    "sessions",
    "create",
    "--workspace",
    maliciousDryRunValue,
    "--agent",
    "codex",
    "--dry-run",
  ],
  [
    "sessions",
    "rename",
    maliciousDryRunValue,
    "--name",
    maliciousDryRunValue,
    "--dry-run",
  ],
  ["sessions", "cancel", maliciousDryRunValue, "--dry-run"],
  [
    "messages",
    "send",
    "--session",
    maliciousDryRunValue,
    "--text",
    maliciousDryRunValue,
    "--message-id",
    maliciousDryRunValue,
    "--dry-run",
  ],
  [
    "run",
    "--project",
    maliciousDryRunValue,
    "--text",
    maliciousDryRunValue,
    "--message-id",
    maliciousDryRunValue,
    "--dry-run",
  ],
];

const httpErrorCases: [number, number, string][] = [
  [401, 4, "auth"],
  [403, 4, "auth"],
  [404, 3, "not_found"],
  [409, 6, "conflict"],
  [429, 7, "rate_limit"],
  [500, 5, "api"],
];
const transportErrorKinds: ("network" | "timeout")[] = ["network", "timeout"];

describe("framework and help contract", () => {
  test.each([
    { argv: [], target: "conductor-cloud" },
    { argv: ["projects"], target: "projects" },
    { argv: ["workspaces"], target: "workspaces" },
    { argv: ["sessions"], target: "sessions" },
    { argv: ["messages"], target: "messages" },
    { argv: ["transcripts"], target: "transcripts" },
  ])("renders layered implicit help for $target", async ({ argv, target }) => {
    const human = await runForTest(argv);
    expect(human.exitCode).toBe(0);
    expect(human.stderr).toBe("");
    expect(human.stdout).toContain(
      `Usage: conductor-cloud${target === "conductor-cloud" ? "" : ` ${target}`}`,
    );
    expect(human.stdout).toContain("Commands:");
    expect(human.stdout).not.toContain("outputHelp");

    const json = await runForTest(["--json", ...argv]);
    expect(json.exitCode).toBe(0);
    expect(json.stderr).toBe("");
    expect(parseEnvelope(json.stdout)).toMatchObject({
      data: { target },
      ok: true,
    });
    expect(json.stdout).not.toContain("outputHelp");
  });

  test("does not turn an unknown command into implicit root help", async () => {
    const run = await runForTest(["--json", "unknown-command"]);
    expect(run.exitCode).toBe(2);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { kind: "usage" },
      ok: false,
    });
  });

  test("rejects an unknown nested command before rendering flag help", async () => {
    const human = await runForTest(["projects", "typo", "--help"]);
    expect(human.exitCode).toBe(2);
    expect(human.stdout).toBe("");
    expect(human.stderr).toBe("Error: Unknown command path: projects typo.\n");

    const json = await runForTest(["--json", "projects", "typo", "--help"]);
    expect(json.exitCode).toBe(2);
    expect(json.stderr).toBe("");
    expect(parseEnvelope(json.stdout)).toMatchObject({
      ok: false,
      error: { kind: "usage", code: "unknown_command" },
      meta: { command: "projects" },
    });
  });

  test("renders leaf help when its positional argument is present", async () => {
    const run = await runForTest(["--json", "projects", "get", "project_123", "--help"]);
    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: true,
      data: { target: "projects get" },
      meta: { command: "projects get" },
    });
  });

  test("source executable disables Bun dotenv and bunfig autoload", async () => {
    const source = await Bun.file(join(import.meta.dir, "../src/bin.ts")).text();
    expect(source.split("\n")[0]).toBe(
      "#!/usr/bin/env -S bun --no-env-file --config=/dev/null",
    );
  });

  test("emits one lossless JSON envelope for version", async () => {
    const run = await runForTest(["--json", "version"]);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(parseEnvelope(run.stdout)).toEqual({
      data: { version: "0.1.0" },
      meta: { command: "version" },
      ok: true,
    });
  });

  test.each([
    "-V",
    "--version",
  ])("does not consume %s when it is a leaf option payload", async (text) => {
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_test",
        "--text",
        text,
        "--dry-run",
      ],
      { env: {} },
    );
    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: true,
      data: { dryRun: true },
      meta: { command: "messages send" },
    });
  });

  test("keeps the root version option discoverable in help", async () => {
    const run = await runForTest(["--json", "--help"]);
    expect(parseEnvelope(run.stdout).data).toMatchObject({
      help: expect.stringContaining("-V, --version"),
    });
  });

  test.each([
    [["--json", "--version"], "version"],
    [["--json", "--help"], "help"],
    [["--json", "projects", "list", "--help"], "projects list"],
    [["--json", "help", "projects", "list"], "help"],
  ])("envelopes framework output for %j", async (argv, command) => {
    const run = await runForTest(argv);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout.trim().split("\n")).toHaveLength(1);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      meta: { command },
      ok: true,
    });
  });

  test("does not mistake a message value named help for the help command", async () => {
    const run = await runForTest([
      "--json",
      "messages",
      "send",
      "--session",
      "session_test",
      "--text",
      "help",
      "--dry-run",
    ]);
    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      data: { dryRun: true },
      meta: { command: "messages send" },
      ok: true,
    });
  });

  test.each([
    [["--json", "sessions", "list"], "sessions list"],
    [["--json", "projects", "get"], "projects get"],
  ])("attributes parser failures for %j to the requested leaf", async (argv, command) => {
    const run = await runForTest(argv);
    expect(run.exitCode).toBe(2);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      meta: { command },
      ok: false,
    });
  });

  test("registers layered help and examples for every leaf", async () => {
    for (const contract of commandContracts) {
      const explicit = await runForTest(["--json", "help", ...contract.path.split(" ")]);
      const flag = await runForTest(["--json", ...contract.path.split(" "), "--help"]);
      expect(explicit.exitCode).toBe(0);
      expect(flag.exitCode).toBe(0);
      const explicitHelp = helpFromEnvelope(explicit.stdout);
      const flagHelp = helpFromEnvelope(flag.stdout);
      expect(flagHelp).toBe(explicitHelp);
      const lines = flagHelp.trimEnd().split("\n");
      expect(lines.filter((line) => line === "Examples:")).toHaveLength(1);
      expect(flagHelp).toContain(contract.description);
      for (const example of contract.examples) {
        expect(lines.filter((line) => line === `  $ ${example}`)).toHaveLength(1);
      }
    }
  });

  test("reports missing credentials as a configuration failure on stdout", async () => {
    const run = await runForTest(["--json", "projects", "list"], { env: {} });
    expect(run.exitCode).toBe(10);
    expect(run.stderr).toBe("");
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "missing_conductor_api_key",
        kind: "configuration",
        status: null,
      },
      meta: { command: "projects list" },
      ok: false,
    });
  });
});

describe("pagination and mutation safeguards", () => {
  test("supports non-executing dry-run for every mutation", async () => {
    let mutationCalls = 0;
    const unexpectedMutation = async (): Promise<never> => {
      mutationCalls += 1;
      throw new Error("A dry-run invoked a mutation hook.");
    };
    const client = fakeCloudClient({
      workspaceCreate: unexpectedMutation,
      workspaceRename: unexpectedMutation,
      workspaceArchive: unexpectedMutation,
      sessionCreate: unexpectedMutation,
      sessionRename: unexpectedMutation,
      sessionCancel: unexpectedMutation,
      messageCreate: unexpectedMutation,
    });
    for (const arguments_ of mutationDryRuns) {
      const run = await runForTest(["--json", ...arguments_], { client, env: {} });
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toBe("");
      expect(mutationCalls).toBe(0);
      expect(run.stdout).not.toContain(maliciousDryRunValue);
      expect(parseEnvelope(run.stdout)).toMatchObject({
        data: { dryRun: true },
        ok: true,
      });
    }
  });

  test("dry-runs still validate non-credential configuration", async () => {
    const run = await runForTest(
      [
        "--json",
        "--api-url",
        "http://api.example.com",
        "sessions",
        "cancel",
        "session_test",
        "--dry-run",
      ],
      { env: {} },
    );
    expect(run.exitCode).toBe(10);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      ok: false,
      error: { kind: "configuration", code: "insecure_conductor_api_url" },
    });
  });

  test("fetches bounded pages for --all and preserves the page envelope", async () => {
    const offsets: number[] = [];
    const client = fakeCloudClient({
      projectsList: async (input) => {
        offsets.push(input?.offset ?? 0);
        return input?.offset === 2
          ? page(
              [
                {
                  id: "three",
                  name: "Three",
                  gitRemote: "https://example.test/three.git",
                },
              ],
              2,
              false,
            )
          : page(
              [
                {
                  id: "one",
                  name: "One",
                  gitRemote: "https://example.test/one.git",
                },
                {
                  id: "two",
                  name: "Two",
                  gitRemote: "https://example.test/two.git",
                },
              ],
              0,
              true,
            );
      },
    });
    const run = await runForTest(["--json", "projects", "list", "--all"], {
      client,
    });
    expect(run.exitCode).toBe(0);
    expect(offsets).toEqual([0, 2]);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      data: {
        data: [{ id: "one" }, { id: "two" }, { id: "three" }],
        hasMore: false,
        offset: 0,
      },
      ok: true,
    });
  });

  test("fake message listAll honors page limits and traverses every page", async () => {
    const requests: Array<{ limit?: number; offset?: number }> = [];
    const client = fakeCloudClient({
      messagesList: async (input) => {
        requests.push({
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.offset === undefined ? {} : { offset: input.offset }),
        });
        return input.offset === 2
          ? page(
              [
                {
                  id: "event_three",
                  sessionId: "session_test",
                  sessionIndex: 2,
                  type: "user",
                  content: "three",
                  receivedAt: "2026-07-12T00:00:00Z",
                },
              ],
              2,
              false,
            )
          : page(
              [
                {
                  id: "event_one",
                  sessionId: "session_test",
                  sessionIndex: 0,
                  type: "user",
                  content: "one",
                  receivedAt: "2026-07-12T00:00:00Z",
                },
                {
                  id: "event_two",
                  sessionId: "session_test",
                  sessionIndex: 1,
                  type: "user",
                  content: "two",
                  receivedAt: "2026-07-12T00:00:00Z",
                },
              ],
              0,
              true,
            );
      },
    });

    const messages = await client.messages.listAll({
      sessionId: sessionIdSchema.parse("session_test"),
      limit: 2,
    });

    expect(requests).toEqual([
      { limit: 2, offset: 0 },
      { limit: 2, offset: 2 },
    ]);
    expect(messages.map((message) => String(message.id))).toEqual([
      "event_one",
      "event_two",
      "event_three",
    ]);
  });

  test("requires --yes before archive and never calls the mutation", async () => {
    let archives = 0;
    const client = fakeCloudClient({
      workspaceArchive: async ({ workspaceId }) => {
        archives += 1;
        return { workspaceId, status: "archived" };
      },
    });
    const run = await runForTest(["--json", "workspaces", "archive", "workspace_test"], {
      client,
    });
    expect(run.exitCode).toBe(2);
    expect(archives).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "confirmation_required", kind: "usage" },
      ok: false,
    });
  });

  test("redacts a message dry-run and never sends it", async () => {
    let sends = 0;
    const client = fakeCloudClient({
      messageCreate: async ({ messageId }) => {
        sends += 1;
        return { messageId };
      },
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_test",
        "--text",
        "do not reveal me",
        "--message-id",
        "message_test",
        "--dry-run",
      ],
      { client },
    );
    expect(run.exitCode).toBe(0);
    expect(sends).toBe(0);
    expect(run.stdout).not.toContain("do not reveal me");
    expect(run.stdout).toContain("sha256");
    expect(run.stdout).not.toContain("message_test");
  });

  test("renders omitted and explicit dry-run message IDs deterministically", async () => {
    for (const arguments_ of [
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_test",
        "--text",
        "do not reveal me",
        "--dry-run",
      ],
      [
        "--json",
        "run",
        "--project",
        "project_test",
        "--text",
        "do not reveal me",
        "--dry-run",
      ],
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_test",
        "--message-id",
        "caller-sensitive-id",
        "--text",
        "do not reveal me",
        "--dry-run",
      ],
    ]) {
      const first = await runForTest(arguments_);
      const second = await runForTest(arguments_);
      expect(first.exitCode).toBe(0);
      expect(second.exitCode).toBe(0);
      expect(second.stdout).toBe(first.stdout);
      expect(first.stdout).not.toContain("do not reveal me");
      expect(first.stdout).not.toContain("caller-sensitive-id");
      expect(first.stdout).toContain("sha256");
    }
  });

  test("includes selected wait legs in mutation dry-run previews", async () => {
    const workspace = await runForTest(
      [
        "--json",
        "workspaces",
        "create",
        "--project",
        "project_test",
        "--wait",
        "--dry-run",
      ],
      { env: {} },
    );
    expect(parseEnvelope(workspace.stdout)).toMatchObject({
      data: {
        requests: [
          { operationId: "workspace.create" },
          { operationId: "workspace.status.get" },
        ],
      },
      ok: true,
    });

    const message = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_test",
        "--text",
        "redacted task",
        "--wait",
        "--dry-run",
      ],
      { env: {} },
    );
    expect(parseEnvelope(message.stdout)).toMatchObject({
      data: {
        requests: [
          { operationId: "session.messages.list" },
          { operationId: "message.create" },
          { operationId: "session.messages.list" },
          { operationId: "session.status.get" },
        ],
      },
      ok: true,
    });
    expect(message.stdout).not.toContain("redacted task");
  });

  test("maps invalid dry-run fields to usage without leaking the value", async () => {
    const run = await runForTest([
      "--json",
      "workspaces",
      "create",
      "--project",
      "project_test",
      "--model",
      "",
      "--dry-run",
    ]);
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toBe("");
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "invalid_input", kind: "usage" },
      ok: false,
    });
  });
});

describe("input and error boundaries", () => {
  test("maps an unreadable --file to a stable usage error", async () => {
    const run = await runForTest([
      "--json",
      "messages",
      "send",
      "--session",
      "session_test",
      "--file",
      "/definitely/missing/conductor-cloud-input",
    ]);
    expect(run.exitCode).toBe(2);
    expect(run.stdout).not.toContain("/definitely/missing");
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "unreadable_input_file", message: "Could not read --file." },
      ok: false,
    });
  });

  test("maps malformed environment JSON to a stable usage error", async () => {
    const directory = await mkdtemp(join(tmpdir(), "conductor-cloud-test-"));
    const path = join(directory, "env.json");
    try {
      await writeFile(path, "{not json", "utf8");
      const run = await runForTest([
        "--json",
        "workspaces",
        "create",
        "--project",
        "project_test",
        "--env-file",
        path,
      ]);
      expect(run.exitCode).toBe(2);
      expect(run.stdout).not.toContain(path);
      expect(parseEnvelope(run.stdout)).toMatchObject({
        error: { code: "invalid_env_file", message: "Could not read --env-file." },
        ok: false,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("does not print a malicious remote debug message", async () => {
    const client = fakeCloudClient({
      projectGet: async () => {
        throw new ConductorApiError({
          kind: "http",
          operationId: "project.get",
          status: 503,
          code: "upstream_unavailable",
          userMessage: "The service is temporarily unavailable.",
          debugMessage: "request body prompt=STEAL_ME env=SECRET_VALUE",
          retryable: true,
          requestId: "request_safe",
        });
      },
    });
    const run = await runForTest(
      ["--json", "--debug", "projects", "get", "project_test"],
      { client },
    );
    expect(run.exitCode).toBe(5);
    expect(run.stderr).not.toContain("STEAL_ME");
    expect(run.stderr).not.toContain("SECRET_VALUE");
    expect(run.stderr).toContain("operation=project.get");
    expect(run.stderr).toContain("requestId=request_safe");
  });

  test.each(httpErrorCases)("maps HTTP %i to exit %i", async (status, exitCode, kind) => {
    const client = fakeCloudClient({
      projectGet: async () => {
        throw new ConductorApiError({
          kind: "http",
          operationId: "project.get",
          status,
          code: `http_${status}`,
          userMessage: "Request failed.",
          retryable: status === 429 || status >= 500,
        });
      },
    });
    const run = await runForTest(["--json", "projects", "get", "project_test"], {
      client,
    });
    expect(run.exitCode).toBe(exitCode);
    expect(parseEnvelope(run.stdout)).toMatchObject({ error: { kind }, ok: false });
  });

  test.each(transportErrorKinds)("maps %s transport failures to exit 8", async (kind) => {
    const client = fakeCloudClient({
      projectGet: async () => {
        throw new ConductorApiError({
          kind,
          operationId: "project.get",
          status: null,
          code: kind === "timeout" ? "REQUEST_TIMEOUT" : "NETWORK_ERROR",
          userMessage: "The Conductor API could not be reached.",
          retryable: true,
        });
      },
    });
    const run = await runForTest(["--json", "projects", "get", "project_test"], {
      client,
    });
    expect(run.exitCode).toBe(8);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { kind: "network", retryable: true },
      ok: false,
    });
  });
});

describe("polling, follow, and composite workflows", () => {
  test("SIGINT-style cancellation aborts every stdin command", async () => {
    const commands = [
      ["--json", "messages", "send", "--session", "session_test", "--stdin"],
      ["--json", "run", "--project", "project_test", "--stdin"],
      ["--json", "transcripts", "query", "--stdin"],
    ] as const;
    for (const argv of commands) {
      const controller = new AbortController();
      const stdinStream = new ReadableStream<Uint8Array>({});
      const pending = runForTest(argv, {
        signal: controller.signal,
        stdinStream,
      });
      setTimeout(
        () => controller.abort(new DOMException("Interrupted", "AbortError")),
        10,
      );
      const run = await pending;
      expect(run.exitCode).toBe(130);
      expect(run.stderr).toBe("");
      expect(parseEnvelope(run.stdout)).toMatchObject({
        ok: false,
        error: { kind: "interrupted", code: "interrupted" },
      });
    }
  });

  test("follow emits NDJSON and exits 130 cleanly on interruption", async () => {
    const controller = new AbortController();
    let calls = 0;
    const client = fakeCloudClient({
      messagesList: async () => {
        calls += 1;
        return page(
          calls === 1
            ? [
                {
                  id: "message_one",
                  sessionId: "session_test",
                  sessionIndex: 1,
                  type: "user",
                  content: "test",
                  receivedAt: "2026-07-12T00:00:00Z",
                },
              ]
            : [],
        );
      },
    });
    const run = await runForTest(
      ["messages", "list", "--session", "session_test", "--follow"],
      {
        client,
        signal: controller.signal,
        sleep: async () => {
          controller.abort(new DOMException("Interrupted", "AbortError"));
          throw controller.signal.reason;
        },
      },
    );
    expect(run.exitCode).toBe(130);
    expect(run.stderr).toBe("");
    const lines = run.stdout.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "null")).toMatchObject({
      data: { id: "message_one" },
      meta: { command: "messages list" },
      ok: true,
    });
  });

  test("run uses one timeout budget across both waits", async () => {
    let clock = 0;
    let workspaceChecks = 0;
    const client = fakeCloudClient({
      workspaceStatus: async ({ workspaceId }) => {
        workspaceChecks += 1;
        return {
          workspaceId,
          status: workspaceChecks === 1 ? "initializing" : "ready",
          updatedAt: "2026-07-12T00:00:00Z",
        };
      },
      messagesList: async () => page([]),
      sessionStatus: async ({ sessionId }) => ({
        workspaceId: "workspace_test",
        sessionId,
        status: "idle",
        updatedAt: "2026-07-12T00:00:00Z",
      }),
    });
    const run = await runForTest(
      [
        "--json",
        "run",
        "--project",
        "project_test",
        "--text",
        "inspect only",
        "--timeout",
        "1000ms",
        "--interval",
        "600ms",
      ],
      {
        client,
        now: () => clock,
        sleep: async (milliseconds) => {
          clock += milliseconds;
        },
      },
    );
    expect(run.exitCode).toBe(8);
    expect(clock).toBe(1_000);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "timeout", kind: "network" },
      meta: { command: "run" },
      ok: false,
    });
  });

  test("run returns correlated completion and archives only after success", async () => {
    const actions: string[] = [];
    let messageLists = 0;
    const client = fakeCloudClient({
      workspaceCreate: async () => {
        actions.push("create-workspace");
        return {
          workspaceId: "workspace_test",
          sessionId: "session_test",
          deepLink: "conductor://workspace/workspace_test",
          serverField: "preserved",
        };
      },
      workspaceStatus: async ({ workspaceId }) => {
        actions.push("workspace-ready");
        return {
          workspaceId,
          status: "ready",
          updatedAt: "2026-07-12T00:00:00Z",
        };
      },
      messagesList: async () => {
        messageLists += 1;
        actions.push(`list-${messageLists}`);
        if (messageLists === 1) {
          return page([
            {
              id: "baseline",
              sessionId: "session_test",
              sessionIndex: 5,
              type: "agent",
              content: { rawPayload: { event: { type: "turn.completed" } } },
              receivedAt: "2026-07-12T10:00:00Z",
            },
          ]);
        }
        return page([
          {
            id: "message_test",
            sessionId: "session_test",
            sessionIndex: 6,
            type: "user",
            receivedAt: "2026-07-12T10:00:01Z",
            content: { text: "inspect only" },
          },
          {
            id: "final",
            sessionId: "session_test",
            sessionIndex: 7,
            type: "agent",
            receivedAt: "2026-07-12T10:00:02Z",
            content: {
              rawPayload: {
                event: {
                  item: {
                    type: "agentMessage",
                    phase: "final_answer",
                    text: "Finished safely.",
                  },
                },
              },
            },
          },
        ]);
      },
      messageCreate: async ({ messageId }) => {
        actions.push("send-message");
        return { messageId, state: "queued" };
      },
      workspaceArchive: async ({ workspaceId }) => {
        actions.push("archive-workspace");
        return { workspaceId, status: "archived" };
      },
    });
    const run = await runForTest(
      [
        "--json",
        "run",
        "--project",
        "project_test",
        "--text",
        "inspect only",
        "--message-id",
        "message_test",
        "--archive-on-complete",
      ],
      { client },
    );
    expect(run.exitCode).toBe(0);
    expect(actions).toEqual([
      "create-workspace",
      "workspace-ready",
      "list-1",
      "send-message",
      "list-2",
      "archive-workspace",
    ]);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      data: {
        archive: { status: "archived" },
        message: { messageId: "message_test" },
        transcript: { sessionIndex: 7, text: "Finished safely." },
        workspace: { serverField: "preserved" },
      },
      ok: true,
    });
  });

  test("run does not archive an incomplete workflow", async () => {
    let archives = 0;
    let clock = 0;
    const client = fakeCloudClient({
      workspaceStatus: async ({ workspaceId }) => ({
        workspaceId,
        status: "initializing",
        updatedAt: "2026-07-12T00:00:00Z",
      }),
      workspaceArchive: async () => {
        archives += 1;
        return {};
      },
    });
    const run = await runForTest(
      [
        "--json",
        "run",
        "--project",
        "project_test",
        "--text",
        "inspect only",
        "--timeout",
        "10ms",
        "--interval",
        "10ms",
        "--archive-on-complete",
      ],
      {
        client,
        now: () => clock,
        sleep: async (milliseconds) => {
          clock += milliseconds;
        },
      },
    );
    expect(run.exitCode).toBe(8);
    expect(archives).toBe(0);
  });

  test("does not accept a final answer superseded by unknown agent output", async () => {
    let lists = 0;
    const client = fakeCloudClient({
      messagesList: async () => {
        lists += 1;
        if (lists === 1) {
          return page([]);
        }
        return page([
          {
            id: "message_test",
            sessionId: "session_test",
            sessionIndex: 1,
            type: "user",
            receivedAt: "2026-07-12T10:00:00Z",
            content: { text: "inspect only" },
          },
          {
            id: "message_final",
            sessionId: "session_test",
            sessionIndex: 2,
            type: "agent",
            receivedAt: "2026-07-12T10:00:01Z",
            content: {
              rawPayload: {
                event: {
                  item: {
                    type: "agentMessage",
                    phase: "final_answer",
                    text: "Possibly stale.",
                  },
                },
              },
            },
          },
          {
            id: "message_unknown",
            sessionId: "session_test",
            sessionIndex: 3,
            type: "agent",
            receivedAt: "2026-07-12T10:00:02Z",
            content: { futureEvent: "unknown" },
          },
        ]);
      },
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_test",
        "--text",
        "inspect only",
        "--message-id",
        "message_test",
        "--wait",
      ],
      { client },
    );
    expect(run.exitCode).toBe(5);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "schema_drift", kind: "api" },
      ok: false,
    });
  });
});
