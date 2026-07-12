import type { Command, CommandUnknownOpts } from "@commander-js/extra-typings";
import { publicRemoteConfig } from "../config.ts";
import { CLI_NAME, CLI_VERSION } from "../constants.ts";
import { CliError, usageError } from "../errors.ts";
import { fetchOpenApi } from "../openapi.ts";
import { renderFields } from "../output.ts";
import { examplesFor, registeredHelp } from "../registry.ts";
import type { CliRuntime } from "../runtime.ts";
import { result } from "./common.ts";

export function registerSystemCommands(program: Command, runtime: CliRuntime): void {
  registerWhoami(program, runtime);
  registerDoctor(program, runtime);
  registerOpenApi(program, runtime);
  registerVersion(program, runtime);
  registerHelp(program, runtime);
}

function registerWhoami(program: Command, runtime: CliRuntime): void {
  program
    .command("whoami")
    .description("Show the authenticated Conductor Cloud identity.")
    .addHelpText("after", `\nExamples:\n${examplesFor("whoami")}`)
    .action(async () => {
      await runtime.execute("whoami", async () =>
        result("whoami", await runtime.client().identity.get(), [
          "userId",
          "email",
          "organizationId",
          "authMethod",
        ]),
      );
    });
}

function registerDoctor(program: Command, runtime: CliRuntime): void {
  program
    .command("doctor")
    .description("Check remote configuration, API reachability, and authentication.")
    .addHelpText("after", `\nExamples:\n${examplesFor("doctor")}`)
    .action(async () => {
      await runtime.execute("doctor", async () => {
        const config = runtime.config();
        const identity = await runtime.client().identity.get();
        const openapi = await fetchOpenApi(
          config.baseUrl,
          config.requestTimeoutMs,
          runtime.signal,
        );
        const coverage = openapi.summary.coverage;
        if (
          coverage.missing.length > 0 ||
          coverage.extra.length > 0 ||
          coverage.duplicates.length > 0 ||
          coverage.mismatches.length > 0
        ) {
          throw new CliError("The CLI operation registry does not match the live API.", {
            kind: "api",
            code: "openapi_coverage_mismatch",
            exitCode: 5,
            details: coverage,
          });
        }
        const data = {
          healthy: true,
          checks: {
            configuration: publicRemoteConfig(config),
            identity,
            openapi: openapi.summary,
          },
        };
        return {
          command: "doctor",
          data,
          human: `Conductor Cloud is healthy.\n${renderFields(data.checks, [
            "configuration",
            "identity",
            "openapi",
          ])}`,
        };
      });
    });
}

function registerOpenApi(program: Command, runtime: CliRuntime): void {
  program
    .command("openapi")
    .description("Inspect the live Conductor Cloud OpenAPI document.")
    .option("--raw", "Stream the exact remote OpenAPI document.")
    .addHelpText("after", `\nExamples:\n${examplesFor("openapi")}`)
    .action(async (options) => {
      const config = runtime.config(false);
      if (options.raw === true) {
        await runtime.stream("openapi", async () => {
          const openapi = await fetchOpenApi(
            config.baseUrl,
            config.requestTimeoutMs,
            runtime.signal,
          );
          runtime.io.stdout(openapi.raw);
        });
        return;
      }
      await runtime.execute("openapi", async () => {
        const openapi = await fetchOpenApi(
          config.baseUrl,
          config.requestTimeoutMs,
          runtime.signal,
        );
        return result("openapi", openapi.summary, [
          "title",
          "version",
          "sha256",
          "operationIds",
          "coverage",
        ]);
      });
    });
}

function registerVersion(program: Command, runtime: CliRuntime): void {
  program
    .command("version")
    .description("Print the conductor-cloud version.")
    .addHelpText("after", `\nExamples:\n${examplesFor("version")}`)
    .action(async () => {
      await runtime.execute("version", async () => ({
        command: "version",
        data: { version: CLI_VERSION },
        human: CLI_VERSION,
      }));
    });
}

function registerHelp(program: Command, runtime: CliRuntime): void {
  program
    .command("help [command...]")
    .description("Show help for the CLI or a nested command.")
    .addHelpText("after", `\nExamples:\n${examplesFor("help")}`)
    .action((path) => {
      const command = findCommand(program, path);
      if (command === undefined) {
        throw usageError(`Unknown command path: ${path.join(" ")}.`, "unknown_command");
      }
      const target = path.join(" ");
      const help = registeredHelp(command, target);
      return runtime.execute("help", async () => ({
        command: "help",
        data: { help, target: target || CLI_NAME },
        human: help,
      }));
    });
}

function findCommand(
  program: Command,
  path: readonly string[],
): CommandUnknownOpts | undefined {
  let current: CommandUnknownOpts = program;
  for (const name of path) {
    const next = current.commands.find((candidate) => candidate.name() === name);
    if (next === undefined) {
      return undefined;
    }
    current = next;
  }
  return current;
}
