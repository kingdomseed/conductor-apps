import type { Command } from "@commander-js/extra-typings";
import type { CreateWorkspaceInput } from "../cloud.ts";
import { timeoutError, withRecoveryDetails } from "../errors.ts";
import {
  parseDuration,
  readEnvironmentFile,
  readExclusiveText,
  redactRequest,
  resolveMessageId,
} from "../input.ts";
import { renderFields } from "../output.ts";
import { transcriptBaseline, waitForFinalAnswer, waitForWorkspace } from "../polling.ts";
import { examplesFor } from "../registry.ts";
import type { CliRuntime } from "../runtime.ts";
import {
  agentValue,
  channelValue,
  requiredStringField,
  workspaceCreationInput,
} from "./common.ts";

export function registerRunCommand(program: Command, runtime: CliRuntime): void {
  program
    .command("run")
    .description("Create a workspace, send a task, and wait for its final answer.")
    .option("--project <project-id>", "Create from an existing project.")
    .option("--repository <url>", "Create from a Git repository URL.")
    .option("--branch <branch>", "Initial Git branch.")
    .option("--name <name>", "Workspace name.")
    .option("--session-name <name>", "First session name.")
    .option("--agent <agent>", "Agent: claude, codex, cursor, or acp.", agentValue)
    .option("--model <model>", "Agent model name.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .option("--env-file <path>", "JSON object of remote environment values.")
    .option("--text <message>", "Task text.")
    .option("--file <path>", "Read task text from a file.")
    .option("--stdin", "Read task text from stdin.")
    .option("--message-id <message-id>", "Caller-supplied message ID.")
    .option("--timeout <duration>", "Workflow timeout.", durationValue, 1_800_000)
    .option("--interval <duration>", "Polling interval.", durationValue, 2_000)
    .option("--archive-on-complete", "Archive the workspace after the workflow.")
    .option("--dry-run", "Preview redacted workflow requests without sending them.")
    .addHelpText("after", `\nExamples:\n${examplesFor("run")}`)
    .action(async (options) => {
      await runtime.execute("run", async () => {
        const message = await readExclusiveText(
          options,
          runtime.io,
          "text",
          runtime.signal,
        );
        const env = await readEnvironmentFile(options.envFile);
        const workspaceInput = workspaceCreationInput({
          ...(options.project === undefined ? {} : { project: options.project }),
          ...(options.repository === undefined ? {} : { repository: options.repository }),
          ...(options.branch === undefined ? {} : { branch: options.branch }),
          ...(options.name === undefined ? {} : { name: options.name }),
          ...(options.sessionName === undefined
            ? {}
            : { sessionName: options.sessionName }),
          ...(options.agent === undefined ? {} : { agent: options.agent }),
          ...(options.model === undefined ? {} : { model: options.model }),
          ...(options.channel === undefined ? {} : { channel: options.channel }),
          env,
        });
        const messageId = resolveMessageId(options.messageId, options.dryRun === true);
        const client = runtime.client();
        if (options.dryRun === true) {
          return workflowDryRun(
            client,
            workspaceInput,
            messageId,
            message,
            options.archiveOnComplete === true,
          );
        }
        const deadline = runtime.io.now() + options.timeout;
        const workspace = await client.workspaces.create(workspaceInput);
        const workspaceId = requiredStringField(workspace, "workspaceId");
        const sessionId = requiredStringField(workspace, "sessionId");
        const deepLink = requiredStringField(workspace, "deepLink");
        const workspaceRecovery = { workspaceId, sessionId, deepLink };
        let status: unknown;
        try {
          status = await waitForWorkspace(client, workspaceId, runtime.io, {
            timeoutMs: remainingTime(deadline, runtime.io.now()),
            intervalMs: options.interval,
            signal: runtime.signal,
            clientForTimeout: (timeoutMs) => runtime.pollingClient(timeoutMs),
          });
        } catch (error) {
          throw withRecoveryDetails(error, {
            stage: "workspace-wait",
            ...workspaceRecovery,
          });
        }
        const statusDetail = optionalStatus(status, "status");
        let baseline: Awaited<ReturnType<typeof transcriptBaseline>>;
        try {
          baseline = await transcriptBaseline(client, sessionId);
        } catch (error) {
          throw withRecoveryDetails(error, {
            stage: "transcript-baseline",
            ...workspaceRecovery,
            ...statusDetail,
          });
        }
        let receipt: unknown;
        try {
          receipt = await client.messages.create({ sessionId, messageId, message });
        } catch (error) {
          throw withRecoveryDetails(error, {
            stage: "message-send",
            ...workspaceRecovery,
            messageId,
            ...statusDetail,
          });
        }
        const messageStatus = optionalMessageStatus(receipt);
        let transcript: Awaited<ReturnType<typeof waitForFinalAnswer>>;
        try {
          transcript = await waitForFinalAnswer(
            client,
            sessionId,
            baseline,
            messageId,
            runtime.io,
            {
              timeoutMs: remainingTime(deadline, runtime.io.now()),
              intervalMs: options.interval,
              signal: runtime.signal,
              clientForTimeout: (timeoutMs) => runtime.pollingClient(timeoutMs),
            },
          );
        } catch (error) {
          throw withRecoveryDetails(error, {
            stage: "message-wait",
            ...workspaceRecovery,
            messageId,
            ...statusDetail,
            ...messageStatus,
          });
        }
        let archive: unknown;
        if (options.archiveOnComplete === true) {
          try {
            archive = await client.workspaces.archive({ workspaceId });
          } catch (error) {
            throw withRecoveryDetails(error, {
              stage: "workspace-archive",
              ...workspaceRecovery,
              messageId,
              ...statusDetail,
              ...messageStatus,
            });
          }
        }
        const data = {
          workspace,
          workspaceId,
          sessionId,
          message: receipt,
          deepLink,
          status,
          transcript,
          ...(archive === undefined ? {} : { archive }),
        };
        return {
          command: "run",
          data,
          human: renderFields(data, [
            "workspaceId",
            "sessionId",
            "deepLink",
            "status",
            "message",
            "transcript",
            "archive",
          ]),
        };
      });
    });
}

function optionalStatus(value: unknown, sourceKey: string): { status?: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const field = Reflect.get(value, sourceKey);
  return typeof field === "string" && field.length > 0 ? { status: field } : {};
}

function optionalMessageStatus(value: unknown): { messageStatus?: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const field = Reflect.get(value, "state");
  return typeof field === "string" && field.length > 0 ? { messageStatus: field } : {};
}

function workflowDryRun(
  client: ReturnType<CliRuntime["client"]>,
  workspaceInput: CreateWorkspaceInput,
  messageId: string,
  message: string,
  archiveOnComplete: boolean,
) {
  const requests = [
    client.prepare("workspace.create", workspaceInput),
    client.prepare("workspace.status.get", {
      workspaceId: "<created-workspace-id>",
    }),
    client.prepare("session.messages.list", {
      sessionId: "<created-session-id>",
      limit: 100,
    }),
    client.prepare("message.create", {
      sessionId: "<created-session-id>",
      messageId,
      message,
    }),
    client.prepare("session.messages.list", {
      sessionId: "<created-session-id>",
      limit: 100,
    }),
    client.prepare("session.status.get", {
      sessionId: "<created-session-id>",
    }),
    ...(archiveOnComplete
      ? [client.prepare("workspace.archive", { workspaceId: "<created-workspace-id>" })]
      : []),
  ].map((request) => redactRequest(request));
  const data = { dryRun: true, requests };
  return {
    command: "run",
    data,
    human: `Dry run; no requests sent.\n${renderFields(data, ["requests"])}`,
  };
}

function remainingTime(deadline: number, now: number): number {
  const remaining = deadline - now;
  if (remaining <= 0) {
    throw timeoutError("The workflow timed out.");
  }
  return remaining;
}

function durationValue(value: string): number {
  return parseDuration(value, "Duration");
}
