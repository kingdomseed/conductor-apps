import {
  Command,
  CommanderError,
  type CommandUnknownOpts,
  Help,
  Option,
} from "@commander-js/extra-typings";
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
import { usageError } from "./errors.ts";
import { parseDuration } from "./input.ts";
import { writeError, writeSuccess } from "./output.ts";
import {
  configureRegisteredLeaves,
  registeredCommandPath,
  registeredHelp,
} from "./registry.ts";
import { CliRuntime, defaultIo } from "./runtime.ts";
import { normalizeTopLevelError, RenderedCliError } from "./runtime-errors.ts";
import type { CliIo, GlobalOptions } from "./types.ts";

export type RunCliOptions = {
  io?: CliIo;
  signal?: AbortSignal;
  clientFactory?: CloudClientFactory;
};

type CommandResolution = {
  command: CommandUnknownOpts;
  path: string;
  unknownPath?: string;
};

export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<number> {
  const io = options.io ?? defaultIo();
  const signal = options.signal ?? new AbortController().signal;
  let program: Command | undefined;
  let runtime: CliRuntime | undefined;
  let requestedCommand = CLI_NAME;
  try {
    const created = createProgram(io, signal, options.clientFactory ?? createCloudClient);
    program = created.program;
    runtime = created.runtime;
    requestedCommand = commandPathFromArgv(program, argv) ?? CLI_NAME;
    if (renderFrameworkRequest(program, io, argv)) {
      return 0;
    }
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
    const argvOptions = optionsFromArgv(argv);
    const runtimeOptions = runtime?.globalOptions();
    const global: GlobalOptions = {
      ...runtimeOptions,
      json: runtimeOptions?.json === true || argvOptions.json,
      debug: runtimeOptions?.debug === true || argvOptions.debug,
    };
    writeError(
      io,
      runtime?.activeCommand === CLI_NAME
        ? requestedCommand
        : (runtime?.activeCommand ?? requestedCommand),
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
  const defaultHelp = new Help();
  const versionHelpOption = new Option("-V, --version", "output the version number");
  program.configureHelp({
    visibleOptions: (command) => {
      const options = defaultHelp.visibleOptions(command);
      return command === program ? [versionHelpOption, ...options] : options;
    },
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
  configureRegisteredLeaves(program);
  program.hook("preAction", (_command, actionCommand) => {
    const path = registeredCommandPath(actionCommand);
    if (path !== undefined) {
      runtime.activate(path);
    }
  });
  return { program, runtime };
}

function renderFrameworkRequest(
  program: Command,
  io: CliIo,
  argv: readonly string[],
): boolean {
  const options = optionsFromArgv(argv);
  const helpIndex = argv.findIndex((token) => token === "--help" || token === "-h");
  const requested = commandFromTokens(program, argv);
  const explicitHelpIndex = requested.path === "help" ? argv.indexOf("help") : -1;
  if (helpIndex >= 0 || explicitHelpIndex >= 0) {
    const explicit = explicitHelpIndex >= 0 && helpIndex < 0;
    const target = explicit
      ? exactCommandPath(program, argv.slice(explicitHelpIndex + 1))
      : commandFromTokens(program, argv.slice(0, helpIndex));
    if (target === undefined) {
      return false;
    }
    if (target.unknownPath !== undefined) {
      throw usageError(`Unknown command path: ${target.unknownPath}.`, "unknown_command");
    }
    const help = registeredHelp(target.command, target.path);
    writeSuccess(
      io,
      {
        command: explicit ? "help" : target.path || "help",
        data: { help, target: target.path || CLI_NAME },
        human: help,
      },
      options.json,
    );
    return true;
  }
  if (isRootVersionRequest(argv)) {
    writeSuccess(
      io,
      { command: "version", data: { version: CLI_VERSION }, human: CLI_VERSION },
      options.json,
    );
    return true;
  }
  const implicitHelpTarget = commandGroupFromExactInvocation(program, argv);
  if (implicitHelpTarget !== undefined) {
    const help = registeredHelp(implicitHelpTarget.command, implicitHelpTarget.path);
    writeSuccess(
      io,
      {
        command: implicitHelpTarget.path || "help",
        data: {
          help,
          target: implicitHelpTarget.path || CLI_NAME,
        },
        human: help,
      },
      options.json,
    );
    return true;
  }
  return false;
}

function isRootVersionRequest(argv: readonly string[]): boolean {
  let versionTokens = 0;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--json" || token === "--debug") {
      continue;
    }
    if (token === "--api-url" || token === "--request-timeout") {
      if (argv[index + 1] === undefined) {
        return false;
      }
      index += 1;
      continue;
    }
    if (token?.startsWith("--api-url=") || token?.startsWith("--request-timeout=")) {
      continue;
    }
    if (token === "-V" || token === "--version") {
      versionTokens += 1;
      continue;
    }
    return false;
  }
  return versionTokens === 1;
}

function commandGroupFromExactInvocation(
  program: CommandUnknownOpts,
  argv: readonly string[],
): { command: CommandUnknownOpts; path: string } | undefined {
  const commandNames = invocationCommandNames(argv);
  if (commandNames === undefined) {
    return undefined;
  }
  const target = exactCommandPath(program, commandNames);
  return target !== undefined && target.command.commands.length > 0 ? target : undefined;
}

function invocationCommandNames(argv: readonly string[]): readonly string[] | undefined {
  const names: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) {
      continue;
    }
    if (token === "--json" || token === "--debug") {
      continue;
    }
    if (token === "--api-url" || token === "--request-timeout") {
      if (argv[index + 1] === undefined) {
        return undefined;
      }
      index += 1;
      continue;
    }
    if (token.startsWith("--api-url=") || token.startsWith("--request-timeout=")) {
      continue;
    }
    if (token.startsWith("-")) {
      return undefined;
    }
    names.push(token);
  }
  return names;
}

function exactCommandPath(
  program: CommandUnknownOpts,
  tokens: readonly string[],
): CommandResolution | undefined {
  const names = tokens.filter((token) => !token.startsWith("-"));
  let current: CommandUnknownOpts = program;
  const path: string[] = [];
  for (const name of names) {
    const next = current.commands.find((candidate) => candidate.name() === name);
    if (next === undefined) {
      return undefined;
    }
    current = next;
    path.push(name);
  }
  return { command: current, path: path.join(" ") };
}

function commandFromTokens(
  program: CommandUnknownOpts,
  tokens: readonly string[],
): CommandResolution {
  let current: CommandUnknownOpts = program;
  const path: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) {
      continue;
    }
    if (token === "--api-url" || token === "--request-timeout") {
      index += 1;
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    const next = current.commands.find((candidate) => candidate.name() === token);
    if (next === undefined) {
      if (current.commands.length > 0) {
        return {
          command: current,
          path: path.join(" "),
          unknownPath: [...path, token].join(" "),
        };
      }
      continue;
    }
    current = next;
    path.push(token);
  }
  return { command: current, path: path.join(" ") };
}

function commandPathFromArgv(
  program: CommandUnknownOpts,
  argv: readonly string[],
): string | undefined {
  return commandFromTokens(program, argv).path || undefined;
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
