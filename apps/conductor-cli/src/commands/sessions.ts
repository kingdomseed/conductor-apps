import type { Command } from "@commander-js/extra-typings";
import { parseDuration } from "../input.ts";
import { listWithAll } from "../pagination.ts";
import { waitForSession } from "../polling.ts";
import { examplesFor } from "../registry.ts";
import type { CliRuntime } from "../runtime.ts";
import {
  agentValue,
  assertYesOrDryRun,
  channelValue,
  dryRunResult,
  listResult,
  nonNegativeInteger,
  optionalChannel,
  optionalPageOptions,
  positiveInteger,
  result,
} from "./common.ts";

export function registerSessionCommands(program: Command, runtime: CliRuntime): void {
  const sessions = program.command("sessions").description("Manage remote sessions.");
  registerList(sessions, runtime);
  registerCreate(sessions, runtime);
  registerGet(sessions, runtime);
  registerRename(sessions, runtime);
  registerStatus(sessions, runtime);
  registerWait(sessions, runtime);
  registerCancel(sessions, runtime);
}

function registerList(sessions: Command, runtime: CliRuntime): void {
  sessions
    .command("list")
    .description("List sessions belonging to a remote workspace.")
    .requiredOption("--workspace <workspace-id>", "Workspace ID.")
    .option("--limit <count>", "Maximum items per page.", positiveInteger)
    .option("--offset <count>", "Zero-based result offset.", nonNegativeInteger)
    .option("--all", "Fetch all pages, bounded to 10,000 items.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .addHelpText("after", `\nExamples:\n${examplesFor("sessions list")}`)
    .action(async (options) => {
      await runtime.execute("sessions list", async () => {
        const data = await listWithAll(optionalPageOptions(options), (page) =>
          runtime.client().sessions.list({
            workspaceId: options.workspace,
            ...optionalChannel(options.channel),
            ...page,
          }),
        );
        return listResult("sessions list", data, [
          "id",
          "name",
          "model",
          "resolvedModel",
          "deepLink",
        ]);
      });
    });
}

function registerCreate(sessions: Command, runtime: CliRuntime): void {
  sessions
    .command("create")
    .description("Create a session in a remote workspace.")
    .requiredOption("--workspace <workspace-id>", "Workspace ID.")
    .option("--session-id <session-id>", "Caller-supplied session ID.")
    .option("--name <name>", "Session name.")
    .requiredOption(
      "--agent <agent>",
      "Agent: claude, codex, cursor, or acp.",
      agentValue,
    )
    .option("--model <model>", "Agent model name.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .option("--dry-run", "Preview the request without sending it.")
    .addHelpText("after", `\nExamples:\n${examplesFor("sessions create")}`)
    .action(async (options) => {
      await runtime.execute("sessions create", async () => {
        const input = {
          workspaceId: options.workspace,
          agent: options.agent,
          ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
          ...(options.name === undefined ? {} : { name: options.name }),
          ...(options.model === undefined ? {} : { model: options.model }),
          ...optionalChannel(options.channel),
        };
        const client = runtime.client();
        return options.dryRun === true
          ? dryRunResult("sessions create", client, "session.create", input)
          : result("sessions create", await client.sessions.create(input), [
              "id",
              "name",
              "model",
              "resolvedModel",
              "deepLink",
            ]);
      });
    });
}

function registerGet(sessions: Command, runtime: CliRuntime): void {
  sessions
    .command("get")
    .description("Get a remote session.")
    .argument("<session-id>", "Session ID.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .addHelpText("after", `\nExamples:\n${examplesFor("sessions get")}`)
    .action(async (sessionId, options) => {
      await runtime.execute("sessions get", async () =>
        result(
          "sessions get",
          await runtime.client().sessions.get({
            sessionId,
            ...optionalChannel(options.channel),
          }),
          ["id", "name", "model", "resolvedModel", "deepLink"],
        ),
      );
    });
}

function registerRename(sessions: Command, runtime: CliRuntime): void {
  sessions
    .command("rename")
    .description("Rename a remote session.")
    .argument("<session-id>", "Session ID.")
    .requiredOption("--name <name>", "New session name.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .option("--dry-run", "Preview the request without sending it.")
    .addHelpText("after", `\nExamples:\n${examplesFor("sessions rename")}`)
    .action(async (sessionId, options) => {
      await runtime.execute("sessions rename", async () => {
        const input = {
          sessionId,
          name: options.name,
          ...optionalChannel(options.channel),
        };
        const client = runtime.client();
        return options.dryRun === true
          ? dryRunResult("sessions rename", client, "session.rename", input)
          : result("sessions rename", await client.sessions.rename(input), [
              "id",
              "name",
              "deepLink",
            ]);
      });
    });
}

function registerStatus(sessions: Command, runtime: CliRuntime): void {
  sessions
    .command("status")
    .description("Get remote session execution status.")
    .argument("<session-id>", "Session ID.")
    .addHelpText("after", `\nExamples:\n${examplesFor("sessions status")}`)
    .action(async (sessionId) => {
      await runtime.execute("sessions status", async () =>
        result("sessions status", await runtime.client().sessions.status({ sessionId }), [
          "workspaceId",
          "sessionId",
          "status",
          "updatedAt",
          "errorMessage",
        ]),
      );
    });
}

function registerWait(sessions: Command, runtime: CliRuntime): void {
  sessions
    .command("wait")
    .description("Wait for a remote session to become idle.")
    .argument("<session-id>", "Session ID.")
    .option("--timeout <duration>", "Wait timeout.", durationValue, 1_800_000)
    .option("--interval <duration>", "Polling interval.", durationValue, 2_000)
    .addHelpText("after", `\nExamples:\n${examplesFor("sessions wait")}`)
    .action(async (sessionId, options) => {
      await runtime.execute("sessions wait", async () =>
        result(
          "sessions wait",
          await waitForSession(runtime.client(), sessionId, runtime.io, {
            timeoutMs: options.timeout,
            intervalMs: options.interval,
            signal: runtime.signal,
            clientForTimeout: (timeoutMs) => runtime.pollingClient(timeoutMs),
          }),
          ["workspaceId", "sessionId", "status", "updatedAt", "errorMessage"],
        ),
      );
    });
}

function registerCancel(sessions: Command, runtime: CliRuntime): void {
  sessions
    .command("cancel")
    .description("Cancel queued or active work in a remote session.")
    .argument("<session-id>", "Session ID.")
    .option("--yes", "Confirm the destructive action.")
    .option("--dry-run", "Preview the request without sending it.")
    .addHelpText("after", `\nExamples:\n${examplesFor("sessions cancel")}`)
    .action(async (sessionId, options) => {
      await runtime.execute("sessions cancel", async () => {
        assertYesOrDryRun(options);
        const input = { sessionId };
        const client = runtime.client();
        return options.dryRun === true
          ? dryRunResult("sessions cancel", client, "session.cancel", input)
          : result("sessions cancel", await client.sessions.cancel(input), [
              "workspaceId",
              "sessionId",
              "status",
              "canceledQueuedMessages",
            ]);
      });
    });
}

function durationValue(value: string): number {
  return parseDuration(value, "Duration");
}
