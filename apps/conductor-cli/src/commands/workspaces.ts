import type { Command } from "@commander-js/extra-typings";
import { withRecoveryDetails } from "../errors.ts";
import { parseDuration, readEnvironmentFile, redactRequest } from "../input.ts";
import { renderFields } from "../output.ts";
import { listWithAll } from "../pagination.ts";
import { waitForWorkspace } from "../polling.ts";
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
  requiredStringField,
  result,
  workspaceCreationInput,
} from "./common.ts";

export function registerWorkspaceCommands(program: Command, runtime: CliRuntime): void {
  const workspaces = program
    .command("workspaces")
    .description("Manage remote workspaces.");
  registerList(workspaces, runtime);
  registerCreate(workspaces, runtime);
  registerGet(workspaces, runtime);
  registerRename(workspaces, runtime);
  registerArchive(workspaces, runtime);
  registerStatus(workspaces, runtime);
  registerWait(workspaces, runtime);
}

function registerList(workspaces: Command, runtime: CliRuntime): void {
  workspaces
    .command("list")
    .description("List workspaces belonging to a project.")
    .requiredOption("--project <project-id>", "Project ID.")
    .option("--limit <count>", "Maximum items per page.", positiveInteger)
    .option("--offset <count>", "Zero-based result offset.", nonNegativeInteger)
    .option("--all", "Fetch all pages, bounded to 10,000 items.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .addHelpText("after", `\nExamples:\n${examplesFor("workspaces list")}`)
    .action(async (options) => {
      await runtime.execute("workspaces list", async () => {
        const data = await listWithAll(optionalPageOptions(options), (page) =>
          runtime.client().workspaces.list({
            projectId: options.project,
            ...optionalChannel(options.channel),
            ...page,
          }),
        );
        return listResult("workspaces list", data, [
          "id",
          "name",
          "createdAt",
          "lastActivityAt",
          "deepLink",
        ]);
      });
    });
}

function registerCreate(workspaces: Command, runtime: CliRuntime): void {
  workspaces
    .command("create")
    .description("Create a remote workspace and first session.")
    .option("--project <project-id>", "Create from an existing project.")
    .option("--repository <url>", "Create from a Git repository URL.")
    .option("--branch <branch>", "Initial Git branch.")
    .option("--name <name>", "Workspace name.")
    .option("--session-name <name>", "First session name.")
    .option("--agent <agent>", "Agent: claude, codex, cursor, or acp.", agentValue)
    .option("--model <model>", "Agent model name.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .option("--env-file <path>", "JSON object of remote environment values.")
    .option("--wait", "Wait until the workspace is ready.")
    .option("--timeout <duration>", "Wait timeout.", durationValue, 1_800_000)
    .option("--interval <duration>", "Polling interval.", durationValue, 2_000)
    .option("--dry-run", "Preview the redacted request without sending it.")
    .addHelpText("after", `\nExamples:\n${examplesFor("workspaces create")}`)
    .action(async (options) => {
      await runtime.execute("workspaces create", async () => {
        const env = await readEnvironmentFile(options.envFile);
        const input = workspaceCreationInput({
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
        const client = runtime.client();
        if (options.dryRun === true) {
          if (options.wait !== true) {
            return dryRunResult("workspaces create", client, "workspace.create", input);
          }
          const requests = [
            client.prepare("workspace.create", input),
            client.prepare("workspace.status.get", {
              workspaceId: "<created-workspace-id>",
            }),
          ].map((request) => redactRequest(request));
          return {
            command: "workspaces create",
            data: { dryRun: true, requests },
            human: `Dry run; no requests sent.\n${renderFields({ requests }, ["requests"])}`,
          };
        }
        const created = await client.workspaces.create(input);
        if (options.wait !== true) {
          return result("workspaces create", created, [
            "workspaceId",
            "sessionId",
            "deepLink",
          ]);
        }
        const workspaceId = requiredStringField(created, "workspaceId");
        const sessionId = requiredStringField(created, "sessionId");
        const deepLink = requiredStringField(created, "deepLink");
        let status: unknown;
        try {
          status = await waitForWorkspace(client, workspaceId, runtime.io, {
            timeoutMs: options.timeout,
            intervalMs: options.interval,
            signal: runtime.signal,
            clientForTimeout: (timeoutMs) => runtime.pollingClient(timeoutMs),
          });
        } catch (error) {
          throw withRecoveryDetails(error, {
            stage: "workspace-wait",
            workspaceId,
            sessionId,
            deepLink,
          });
        }
        return result("workspaces create", { workspace: created, status }, [
          "workspace",
          "status",
        ]);
      });
    });
}

function registerGet(workspaces: Command, runtime: CliRuntime): void {
  workspaces
    .command("get")
    .description("Get a remote workspace.")
    .argument("<workspace-id>", "Workspace ID.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .addHelpText("after", `\nExamples:\n${examplesFor("workspaces get")}`)
    .action(async (workspaceId, options) => {
      await runtime.execute("workspaces get", async () =>
        result(
          "workspaces get",
          await runtime.client().workspaces.get({
            workspaceId,
            ...optionalChannel(options.channel),
          }),
          ["id", "name", "createdAt", "lastActivityAt", "deepLink"],
        ),
      );
    });
}

function registerRename(workspaces: Command, runtime: CliRuntime): void {
  workspaces
    .command("rename")
    .description("Rename a remote workspace.")
    .argument("<workspace-id>", "Workspace ID.")
    .requiredOption("--name <name>", "New workspace name.")
    .option("--channel <channel>", "Desktop channel for deep links.", channelValue)
    .option("--dry-run", "Preview the request without sending it.")
    .addHelpText("after", `\nExamples:\n${examplesFor("workspaces rename")}`)
    .action(async (workspaceId, options) => {
      await runtime.execute("workspaces rename", async () => {
        const input = {
          workspaceId,
          name: options.name,
          ...optionalChannel(options.channel),
        };
        const client = runtime.client();
        return options.dryRun === true
          ? dryRunResult("workspaces rename", client, "workspace.rename", input)
          : result("workspaces rename", await client.workspaces.rename(input), [
              "id",
              "name",
              "deepLink",
            ]);
      });
    });
}

function registerArchive(workspaces: Command, runtime: CliRuntime): void {
  workspaces
    .command("archive")
    .description("Archive a remote workspace.")
    .argument("<workspace-id>", "Workspace ID.")
    .option("--yes", "Confirm the destructive action.")
    .option("--dry-run", "Preview the request without sending it.")
    .addHelpText("after", `\nExamples:\n${examplesFor("workspaces archive")}`)
    .action(async (workspaceId, options) => {
      await runtime.execute("workspaces archive", async () => {
        assertYesOrDryRun(options);
        const input = { workspaceId };
        const client = runtime.client();
        return options.dryRun === true
          ? dryRunResult("workspaces archive", client, "workspace.archive", input)
          : result("workspaces archive", await client.workspaces.archive(input), [
              "workspaceId",
              "status",
            ]);
      });
    });
}

function registerStatus(workspaces: Command, runtime: CliRuntime): void {
  workspaces
    .command("status")
    .description("Get remote workspace lifecycle status.")
    .argument("<workspace-id>", "Workspace ID.")
    .addHelpText("after", `\nExamples:\n${examplesFor("workspaces status")}`)
    .action(async (workspaceId) => {
      await runtime.execute("workspaces status", async () =>
        result(
          "workspaces status",
          await runtime.client().workspaces.status({ workspaceId }),
          ["workspaceId", "status", "lifecycleStep", "updatedAt", "errorMessage"],
        ),
      );
    });
}

function registerWait(workspaces: Command, runtime: CliRuntime): void {
  workspaces
    .command("wait")
    .description("Wait for a remote workspace to become ready.")
    .argument("<workspace-id>", "Workspace ID.")
    .option("--timeout <duration>", "Wait timeout.", durationValue, 1_800_000)
    .option("--interval <duration>", "Polling interval.", durationValue, 2_000)
    .addHelpText("after", `\nExamples:\n${examplesFor("workspaces wait")}`)
    .action(async (workspaceId, options) => {
      await runtime.execute("workspaces wait", async () =>
        result(
          "workspaces wait",
          await waitForWorkspace(runtime.client(), workspaceId, runtime.io, {
            timeoutMs: options.timeout,
            intervalMs: options.interval,
            signal: runtime.signal,
            clientForTimeout: (timeoutMs) => runtime.pollingClient(timeoutMs),
          }),
          ["workspaceId", "status", "lifecycleStep", "updatedAt", "errorMessage"],
        ),
      );
    });
}

function durationValue(value: string): number {
  return parseDuration(value, "Duration");
}
