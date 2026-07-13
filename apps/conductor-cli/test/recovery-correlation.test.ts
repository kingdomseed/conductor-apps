import { describe, expect, test } from "bun:test";
import { ConductorSchemaError } from "@conductor-apps/conductor-client";
import { fakeCloudClient, page, parseEnvelope, runForTest } from "./test-utils.ts";

const finalContent = {
  rawPayload: {
    event: {
      item: {
        type: "agentMessage",
        phase: "final_answer",
        text: "Finished safely.",
      },
    },
  },
};
const now = "2026-07-12T10:00:00Z";

function transcriptMessage(
  id: string,
  sessionIndex: number,
  type: "user" | "userMessage" | "agent",
  content: unknown,
): Record<string, unknown> {
  return {
    id,
    sessionId: "session_recovery",
    sessionIndex,
    type,
    content,
    receivedAt: now,
  };
}

function hostedUserMessage(
  eventId: string,
  userMessageId: string,
  sessionIndex: number,
): Record<string, unknown> {
  return transcriptMessage(eventId, sessionIndex, "userMessage", {
    id: userMessageId,
    text: "redacted user turn",
  });
}

describe("correlated send-and-wait", () => {
  test("correlates the hosted userMessage shape by nested content id", async () => {
    let lists = 0;
    const client = fakeCloudClient({
      messagesList: async () => {
        lists += 1;
        return lists === 1
          ? page([])
          : page([
              hostedUserMessage("event_hosted_1", "message_ours", 1),
              transcriptMessage("event_agent_1", 2, "agent", {
                ...finalContent,
                userMessageId: "message_ours",
              }),
            ]);
      },
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_ours",
        "--text",
        "redacted task",
        "--wait",
      ],
      { client },
    );
    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      data: { finalAnswer: { sessionIndex: 2, text: "Finished safely." } },
      ok: true,
    });
  });

  test("does not confuse the hosted event id with the outbound message id", async () => {
    let lists = 0;
    let clock = 0;
    const client = fakeCloudClient({
      messagesList: async () => {
        lists += 1;
        return lists === 1
          ? page([])
          : page([
              hostedUserMessage("message_ours", "message_other", 1),
              transcriptMessage("event_agent_1", 2, "agent", finalContent),
            ]);
      },
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_ours",
        "--text",
        "redacted task",
        "--wait",
        "--timeout",
        "10ms",
        "--interval",
        "10ms",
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
  });

  test("fails loud when a hosted userMessage turn intervenes", async () => {
    let lists = 0;
    const client = fakeCloudClient({
      messagesList: async () => {
        lists += 1;
        return lists === 1
          ? page([])
          : page([
              hostedUserMessage("event_hosted_1", "message_ours", 1),
              hostedUserMessage("event_hosted_2", "message_other", 2),
              transcriptMessage("event_agent_1", 3, "agent", finalContent),
            ]);
      },
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_ours",
        "--text",
        "redacted task",
        "--wait",
      ],
      { client },
    );
    expect(run.exitCode).toBe(5);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "ambiguous_message_correlation" },
      ok: false,
    });
  });

  test("does not accept a final answer that arrives without the sent message", async () => {
    let lists = 0;
    let clock = 0;
    const client = fakeCloudClient({
      messagesList: async () => {
        lists += 1;
        return lists === 1
          ? page([])
          : page([
              transcriptMessage("answer_other", 7, "agent", {
                rawPayload: {
                  event: {
                    item: {
                      type: "agentMessage",
                      phase: "final_answer",
                      text: "Answer to somebody else.",
                    },
                  },
                },
              }),
            ]);
      },
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_ours",
        "--text",
        "our private task",
        "--wait",
        "--timeout",
        "10ms",
        "--interval",
        "10ms",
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
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "timeout", kind: "network" },
      ok: false,
    });
  });

  test("fails loud when another user turn intervenes after the sent message", async () => {
    let lists = 0;
    const client = fakeCloudClient({
      messagesList: async () => {
        lists += 1;
        if (lists === 1) {
          return page([]);
        }
        return page([
          transcriptMessage("message_ours", 1, "user", { text: "ours" }),
          transcriptMessage("message_other", 2, "user", { text: "other" }),
          transcriptMessage("answer_other", 3, "agent", finalContent),
        ]);
      },
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_ours",
        "--text",
        "our private task",
        "--wait",
      ],
      { client },
    );
    expect(run.exitCode).toBe(5);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "ambiguous_message_correlation", kind: "api" },
      ok: false,
    });
  });

  test("drains later transcript pages before accepting a final answer", async () => {
    const requests: Array<{ after?: string; offset?: number }> = [];
    const client = fakeCloudClient({
      messagesList: async (input) => {
        requests.push({
          ...(input.after === undefined ? {} : { after: input.after }),
          ...(input.offset === undefined ? {} : { offset: input.offset }),
        });
        if (requests.length === 1) {
          return page([]);
        }
        if (requests.length === 2) {
          return page(
            [
              transcriptMessage("message_ours", 1, "user", { text: "ours" }),
              transcriptMessage("answer_first", 2, "agent", finalContent),
            ],
            0,
            true,
          );
        }
        return page([
          transcriptMessage("unknown_later", 3, "agent", {
            unexpectedShape: true,
          }),
        ]);
      },
    });

    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_ours",
        "--text",
        "redacted task",
        "--wait",
      ],
      { client },
    );

    expect(run.exitCode).toBe(5);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: { code: "schema_drift", kind: "api" },
      ok: false,
    });
    expect(requests).toEqual([{ offset: 0 }, {}, { after: "answer_first" }]);
  });

  test("accepts a final answer after all transcript pages are inspected", async () => {
    const requests: Array<{ after?: string; offset?: number }> = [];
    const client = fakeCloudClient({
      messagesList: async (input) => {
        requests.push({
          ...(input.after === undefined ? {} : { after: input.after }),
          ...(input.offset === undefined ? {} : { offset: input.offset }),
        });
        if (requests.length === 1) {
          return page([]);
        }
        if (requests.length === 2) {
          return page(
            [
              transcriptMessage("message_ours", 1, "user", { text: "ours" }),
              transcriptMessage("answer_first", 2, "agent", finalContent),
            ],
            0,
            true,
          );
        }
        return page([
          transcriptMessage("turn_completed", 3, "agent", {
            rawPayload: {
              event: { type: "turn.completed", usage: { output_tokens: 12 } },
            },
          }),
        ]);
      },
    });

    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_ours",
        "--text",
        "redacted task",
        "--wait",
      ],
      { client },
    );

    expect(run.exitCode).toBe(0);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      data: { finalAnswer: { sessionIndex: 2, text: "Finished safely." } },
      ok: true,
    });
    expect(requests).toEqual([{ offset: 0 }, {}, { after: "answer_first" }]);
  });
});

describe("post-mutation recovery details", () => {
  test("workspace create --wait retains created identifiers after timeout", async () => {
    let clock = 0;
    const client = fakeCloudClient({
      workspaceCreate: async () => ({
        workspaceId: "workspace_recovery",
        sessionId: "session_recovery",
        deepLink:
          "https://conductor.build/workspace_recovery?apiKey=private&sig=signature",
      }),
      workspaceStatus: async () => ({
        workspaceId: "workspace_recovery",
        status: "initializing",
        updatedAt: now,
      }),
    });
    const run = await runForTest(
      [
        "--json",
        "workspaces",
        "create",
        "--project",
        "project_test",
        "--wait",
        "--timeout",
        "10ms",
        "--interval",
        "10ms",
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
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "timeout",
        details: {
          recovery: true,
          stage: "workspace-wait",
          workspaceId: "workspace_recovery",
          sessionId: "session_recovery",
          deepLink:
            "https://conductor.build/workspace_recovery?apiKey=[REDACTED]&sig=[REDACTED]",
        },
        kind: "network",
      },
      ok: false,
    });
    expect(run.stdout).not.toContain("project_test");
    expect(run.stdout).not.toContain("apiKey=private");
    expect(run.stdout).not.toContain("sig=signature");
  });

  test("message send --wait retains receipt identifiers after timeout", async () => {
    let clock = 0;
    const client = fakeCloudClient({
      messagesList: async () => page([]),
      messageCreate: async ({ messageId }) => ({ messageId, state: "queued" }),
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_recovery",
        "--text",
        "do not leak this prompt",
        "--wait",
        "--timeout",
        "10ms",
        "--interval",
        "10ms",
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
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "timeout",
        details: {
          recovery: true,
          stage: "message-wait",
          sessionId: "session_recovery",
          messageId: "message_recovery",
          status: "queued",
        },
      },
      ok: false,
    });
    expect(run.stdout).not.toContain("do not leak this prompt");
  });

  test("message send --wait retains receipt identifiers after interruption", async () => {
    const controller = new AbortController();
    const client = fakeCloudClient({
      messagesList: async () => page([]),
      messageCreate: async ({ messageId }) => ({ messageId, state: "queued" }),
    });
    const run = await runForTest(
      [
        "--json",
        "messages",
        "send",
        "--session",
        "session_recovery",
        "--message-id",
        "message_recovery",
        "--text",
        "do not leak this prompt",
        "--wait",
      ],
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
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "interrupted",
        details: {
          recovery: true,
          stage: "message-wait",
          messageId: "message_recovery",
        },
      },
      ok: false,
    });
  });

  test("workspace create --wait retains identifiers after schema drift", async () => {
    const client = fakeCloudClient({
      workspaceCreate: async () => ({
        workspaceId: "workspace_recovery",
        sessionId: "session_recovery",
        deepLink:
          "https://conductor.build/workspace_recovery?apiKey=private&sig=signature",
      }),
      workspaceStatus: async () => {
        throw new ConductorSchemaError("workspace.status.get", ["status: required"]);
      },
    });
    const run = await runForTest(
      ["--json", "workspaces", "create", "--project", "project_test", "--wait"],
      { client },
    );
    expect(run.exitCode).toBe(5);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "schema_drift",
        details: {
          recovery: true,
          stage: "workspace-wait",
          workspaceId: "workspace_recovery",
        },
      },
      ok: false,
    });
  });

  test("run retains identifiers and original terminal error during workspace wait", async () => {
    const client = fakeCloudClient({
      workspaceCreate: async () => ({
        workspaceId: "workspace_recovery",
        sessionId: "session_recovery",
        deepLink:
          "https://conductor.build/workspace_recovery?apiKey=private&sig=signature",
      }),
      workspaceStatus: async () => ({
        workspaceId: "workspace_recovery",
        status: "archived",
        updatedAt: now,
      }),
    });
    const run = await runForTest(
      [
        "--json",
        "run",
        "--project",
        "project_test",
        "--message-id",
        "message_recovery",
        "--text",
        "do not leak this task",
      ],
      { client },
    );
    expect(run.exitCode).toBe(5);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "workspace_terminal_status",
        details: {
          recovery: true,
          stage: "workspace-wait",
          workspaceId: "workspace_recovery",
          sessionId: "session_recovery",
        },
        kind: "api",
      },
      ok: false,
    });
    expect(run.stdout).not.toContain("do not leak this task");
  });

  test("run retains workspace and message state during final-answer timeout", async () => {
    let clock = 0;
    const client = fakeCloudClient({
      workspaceCreate: async () => ({
        workspaceId: "workspace_recovery",
        sessionId: "session_recovery",
        deepLink: "https://conductor.build/workspace_recovery",
      }),
      workspaceStatus: async () => ({
        workspaceId: "workspace_recovery",
        status: "ready",
        updatedAt: now,
      }),
      messagesList: async () => page([]),
      messageCreate: async ({ messageId }) => ({ messageId, state: "queued" }),
    });
    const run = await runForTest(
      [
        "--json",
        "run",
        "--project",
        "project_test",
        "--message-id",
        "message_recovery",
        "--text",
        "do not leak this task",
        "--timeout",
        "10ms",
        "--interval",
        "10ms",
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
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "timeout",
        details: {
          recovery: true,
          stage: "message-wait",
          workspaceId: "workspace_recovery",
          sessionId: "session_recovery",
          messageId: "message_recovery",
          status: "ready",
          messageStatus: "queued",
        },
      },
      ok: false,
    });
    expect(run.stdout).not.toContain("do not leak this task");
  });

  test("run retains all identifiers and original failure during archive", async () => {
    let lists = 0;
    const client = fakeCloudClient({
      workspaceCreate: async () => ({
        workspaceId: "workspace_recovery",
        sessionId: "session_recovery",
        deepLink: "https://conductor.build/workspace_recovery",
      }),
      workspaceStatus: async () => ({
        workspaceId: "workspace_recovery",
        status: "ready",
        updatedAt: now,
      }),
      messagesList: async () => {
        lists += 1;
        return lists === 1
          ? page([])
          : page([
              transcriptMessage("message_recovery", 1, "user", { text: "task" }),
              transcriptMessage("answer_recovery", 2, "agent", finalContent),
            ]);
      },
      workspaceArchive: async () => {
        throw new Error("archive failed internally");
      },
    });
    const run = await runForTest(
      [
        "--json",
        "run",
        "--project",
        "project_test",
        "--message-id",
        "message_recovery",
        "--text",
        "do not leak this task",
        "--archive-on-complete",
      ],
      { client },
    );
    expect(run.exitCode).toBe(1);
    expect(parseEnvelope(run.stdout)).toMatchObject({
      error: {
        code: "internal_error",
        details: {
          recovery: true,
          stage: "workspace-archive",
          workspaceId: "workspace_recovery",
          sessionId: "session_recovery",
          messageId: "message_recovery",
          status: "ready",
        },
        kind: "internal",
      },
      ok: false,
    });
    expect(run.stdout).not.toContain("do not leak this task");
  });

  test("human errors print concise recovery identifiers", async () => {
    const client = fakeCloudClient({
      workspaceCreate: async () => ({
        workspaceId: "workspace_recovery",
        sessionId: "session_recovery",
        deepLink:
          "https://conductor.build/workspace_recovery?apiKey=private&sig=signature",
      }),
      workspaceStatus: async () => ({
        workspaceId: "workspace_recovery",
        status: "archived",
        updatedAt: now,
      }),
    });
    const run = await runForTest(
      ["workspaces", "create", "--project", "project_test", "--wait"],
      { client },
    );
    expect(run.exitCode).toBe(5);
    expect(run.stderr).toContain("Recovery: stage=workspace-wait");
    expect(run.stderr).toContain("workspaceId=workspace_recovery");
    expect(run.stderr).toContain("sessionId=session_recovery");
    expect(run.stderr).not.toContain("apiKey=private");
    expect(run.stderr).not.toContain("sig=signature");
  });
});
