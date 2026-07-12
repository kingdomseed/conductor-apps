import { Command, CommanderError } from "@commander-js/extra-typings";
import { createCloudClient } from "./client-adapter.ts";
import type { CloudClientFactory } from "./cloud.ts";
import { registerMessageCommands } from "./commands/messages.ts";
import { registerProjectCommands } from "./commands/projects.ts";
import { registerRunCommand } from "./commands/run.ts";
import { registerSessionCommands } from "./commands/sessions.ts";
import { registerSystemCommands } from "./commands/system.ts";
import { registerTranscriptCommands } from "./commands/transcripts.ts";
import { registerWorkspaceCommands } from "./commands/workspaces.ts";
import { CLI_NAME, CLI_VERSION } from "./constants.ts";
import { parseDuration } from "./input.ts";
import { writeError } from "./output.ts";
import { CliRuntime, defaultIo } from "./runtime.ts";
import { normalizeTopLevelError, RenderedCliError } from "./runtime-errors.ts";
import type { CliIo, GlobalOptions } from "./types.ts";

export type RunCliOptions = {
  io?: CliIo;
  signal?: AbortSignal;
  clientFactory?: CloudClientFactory;
};

export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<number> {
  const io = options.io ?? defaultIo();
  const signal = options.signal ?? new AbortController().signal;
  let program: Command | undefined;
  let runtime: CliRuntime | undefined;
  try {
    const created = createProgram(io, signal, options.clientFactory ?? createCloudClient);
    program = created.program;
    runtime = created.runtime;
    await program.parseAsync([...argv], { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof RenderedCliError) {
      return error.exitCode;
    }
    if (error instanceof CommanderError && error.exitCode === 0) {
      return 0;
    }
    const normalized = normalizeTopLevelError(error);
    const global = runtime?.globalOptions() ?? optionsFromArgv(argv);
    writeError(
      io,
      runtime?.activeCommand ?? CLI_NAME,
      normalized,
      global.json,
      global.debug,
    );
    return normalized.exitCode;
  }
}

export function createProgram(
  io: CliIo,
  signal: AbortSignal,
  clientFactory: CloudClientFactory = createCloudClient,
): { program: Command; runtime: CliRuntime } {
  const program = new Command()
    .name(CLI_NAME)
    .description("Control remote Conductor Cloud workspaces through the hosted API.")
    .version(CLI_VERSION)
    .option("--json", "Emit one lossless JSON envelope.")
    .option("--debug", "Write redacted diagnostics to stderr.")
    .option("--api-url <url>", "Override CONDUCTOR_API_URL.")
    .option("--request-timeout <duration>", "Per-request timeout.", requestTimeoutValue)
    .showHelpAfterError(false)
    .showSuggestionAfterError(true)
    .exitOverride()
    .configureOutput({
      writeOut: io.stdout,
      writeErr: () => {},
    });
  const runtime = new CliRuntime({
    io,
    signal,
    clientFactory,
    globalOptions: () => globalOptions(program.opts()),
  });
  registerSystemCommands(program, runtime);
  registerProjectCommands(program, runtime);
  registerWorkspaceCommands(program, runtime);
  registerSessionCommands(program, runtime);
  registerMessageCommands(program, runtime);
  registerTranscriptCommands(program, runtime);
  registerRunCommand(program, runtime);
  return { program, runtime };
}

function globalOptions(options: {
  json?: boolean;
  debug?: boolean;
  apiUrl?: string;
  requestTimeout?: number;
}): GlobalOptions {
  return {
    json: options.json ?? false,
    debug: options.debug ?? false,
    ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
    ...(options.requestTimeout === undefined
      ? {}
      : { requestTimeoutMs: options.requestTimeout }),
  };
}

function optionsFromArgv(argv: readonly string[]): GlobalOptions {
  return {
    json: argv.includes("--json"),
    debug: argv.includes("--debug"),
  };
}

function requestTimeoutValue(value: string): number {
  return parseDuration(value, "Request timeout");
}
