import type { Command, CommandUnknownOpts } from "@commander-js/extra-typings";
import {
  type ConductorOperationId,
  conductorOperations,
} from "@conductor-apps/conductor-client";

export type CommandEffect = "read" | "write" | "destructive" | "workflow";

export type AcceptanceRecipe = {
  argv: readonly string[];
  dryRunArgv?: readonly string[];
};

export type CommandContract = {
  path: string;
  description: string;
  examples: readonly string[];
  effect: CommandEffect;
  /** Operations this command can execute, including conditional workflow legs. */
  operationIds: readonly ConductorOperationId[];
  /** Direct one-to-one API mapping, used for bidirectional OpenAPI coverage. */
  primaryOperationId?: ConductorOperationId;
  acceptance: AcceptanceRecipe;
};

export const commandContracts = [
  {
    path: "whoami",
    description: "Show the authenticated Conductor Cloud identity.",
    examples: ["conductor-cloud whoami", "conductor-cloud --json whoami"],
    effect: "read",
    operationIds: ["me.get"],
    primaryOperationId: "me.get",
    acceptance: { argv: ["whoami"] },
  },
  {
    path: "doctor",
    description: "Check remote configuration, API reachability, and authentication.",
    examples: ["conductor-cloud doctor"],
    effect: "read",
    operationIds: ["me.get"],
    acceptance: { argv: ["doctor"] },
  },
  {
    path: "projects list",
    description: "List accessible Conductor Cloud projects.",
    examples: ["conductor-cloud projects list", "conductor-cloud projects list --all"],
    effect: "read",
    operationIds: ["projects.list"],
    primaryOperationId: "projects.list",
    acceptance: { argv: ["projects", "list", "--all"] },
  },
  {
    path: "projects get",
    description: "Get one Conductor Cloud project.",
    examples: ["conductor-cloud projects get project_123"],
    effect: "read",
    operationIds: ["project.get"],
    primaryOperationId: "project.get",
    acceptance: { argv: ["projects", "get", "project_123"] },
  },
  {
    path: "workspaces list",
    description: "List workspaces belonging to a project.",
    examples: ["conductor-cloud workspaces list --project project_123 --all"],
    effect: "read",
    operationIds: ["project.workspaces.list"],
    primaryOperationId: "project.workspaces.list",
    acceptance: {
      argv: ["workspaces", "list", "--project", "project_123", "--all"],
    },
  },
  {
    path: "workspaces create",
    description: "Create a remote Conductor Cloud workspace and first session.",
    examples: [
      "conductor-cloud workspaces create --project project_123 --name nightly-run",
      "conductor-cloud workspaces create --repository https://github.com/acme/repo --wait",
    ],
    effect: "write",
    operationIds: ["workspace.create", "workspace.status.get"],
    primaryOperationId: "workspace.create",
    acceptance: {
      argv: ["workspaces", "create", "--project", "project_123"],
      dryRunArgv: [
        "workspaces",
        "create",
        "--project",
        "project_123",
        "--env-file",
        "<env-file>",
        "--dry-run",
      ],
    },
  },
  {
    path: "workspaces get",
    description: "Get a remote workspace.",
    examples: ["conductor-cloud workspaces get workspace_123"],
    effect: "read",
    operationIds: ["workspace.get"],
    primaryOperationId: "workspace.get",
    acceptance: { argv: ["workspaces", "get", "workspace_123"] },
  },
  {
    path: "workspaces rename",
    description: "Rename a remote workspace.",
    examples: ["conductor-cloud workspaces rename workspace_123 --name nightly-run"],
    effect: "write",
    operationIds: ["workspace.rename"],
    primaryOperationId: "workspace.rename",
    acceptance: {
      argv: ["workspaces", "rename", "workspace_123", "--name", "renamed"],
      dryRunArgv: [
        "workspaces",
        "rename",
        "workspace_123",
        "--name",
        "secret-name",
        "--dry-run",
      ],
    },
  },
  {
    path: "workspaces archive",
    description: "Archive a remote workspace.",
    examples: ["conductor-cloud workspaces archive workspace_123 --yes"],
    effect: "destructive",
    operationIds: ["workspace.archive"],
    primaryOperationId: "workspace.archive",
    acceptance: {
      argv: ["workspaces", "archive", "workspace_123", "--yes"],
      dryRunArgv: ["workspaces", "archive", "workspace_123", "--dry-run"],
    },
  },
  {
    path: "workspaces status",
    description: "Get remote workspace lifecycle status.",
    examples: ["conductor-cloud workspaces status workspace_123"],
    effect: "read",
    operationIds: ["workspace.status.get"],
    primaryOperationId: "workspace.status.get",
    acceptance: { argv: ["workspaces", "status", "workspace_123"] },
  },
  {
    path: "workspaces wait",
    description: "Wait for a remote workspace to become ready.",
    examples: ["conductor-cloud workspaces wait workspace_123 --timeout 30m"],
    effect: "read",
    operationIds: ["workspace.status.get"],
    acceptance: {
      argv: ["workspaces", "wait", "workspace_123", "--interval", "1ms"],
    },
  },
  {
    path: "sessions list",
    description: "List sessions belonging to a remote workspace.",
    examples: ["conductor-cloud sessions list --workspace workspace_123 --all"],
    effect: "read",
    operationIds: ["workspace.sessions.list"],
    primaryOperationId: "workspace.sessions.list",
    acceptance: {
      argv: ["sessions", "list", "--workspace", "workspace_123", "--all"],
    },
  },
  {
    path: "sessions create",
    description: "Create a session in a remote workspace.",
    examples: ["conductor-cloud sessions create --workspace workspace_123 --agent codex"],
    effect: "write",
    operationIds: ["session.create"],
    primaryOperationId: "session.create",
    acceptance: {
      argv: ["sessions", "create", "--workspace", "workspace_123", "--agent", "codex"],
      dryRunArgv: [
        "sessions",
        "create",
        "--workspace",
        "workspace_123",
        "--agent",
        "codex",
        "--dry-run",
      ],
    },
  },
  {
    path: "sessions get",
    description: "Get a remote session.",
    examples: ["conductor-cloud sessions get session_123"],
    effect: "read",
    operationIds: ["session.get"],
    primaryOperationId: "session.get",
    acceptance: { argv: ["sessions", "get", "session_123"] },
  },
  {
    path: "sessions rename",
    description: "Rename a remote session.",
    examples: ["conductor-cloud sessions rename session_123 --name implementation"],
    effect: "write",
    operationIds: ["session.rename"],
    primaryOperationId: "session.rename",
    acceptance: {
      argv: ["sessions", "rename", "session_123", "--name", "renamed"],
      dryRunArgv: [
        "sessions",
        "rename",
        "session_123",
        "--name",
        "secret-name",
        "--dry-run",
      ],
    },
  },
  {
    path: "sessions status",
    description: "Get remote session execution status.",
    examples: ["conductor-cloud sessions status session_123"],
    effect: "read",
    operationIds: ["session.status.get"],
    primaryOperationId: "session.status.get",
    acceptance: { argv: ["sessions", "status", "session_123"] },
  },
  {
    path: "sessions wait",
    description: "Wait for a remote session to become idle.",
    examples: ["conductor-cloud sessions wait session_123 --timeout 30m"],
    effect: "read",
    operationIds: ["session.status.get"],
    acceptance: {
      argv: ["sessions", "wait", "session_123", "--interval", "1ms"],
    },
  },
  {
    path: "sessions cancel",
    description: "Cancel queued or active work in a remote session.",
    examples: ["conductor-cloud sessions cancel session_123 --yes"],
    effect: "destructive",
    operationIds: ["session.cancel"],
    primaryOperationId: "session.cancel",
    acceptance: {
      argv: ["sessions", "cancel", "session_123", "--yes"],
      dryRunArgv: ["sessions", "cancel", "session_123", "--dry-run"],
    },
  },
  {
    path: "messages list",
    description: "List or follow remote session transcript messages.",
    examples: [
      "conductor-cloud messages list --session session_123 --all",
      "conductor-cloud messages list --session session_123 --follow",
    ],
    effect: "read",
    operationIds: ["session.messages.list"],
    primaryOperationId: "session.messages.list",
    acceptance: {
      argv: ["messages", "list", "--session", "session_123", "--all"],
    },
  },
  {
    path: "messages get",
    description: "Get one remote transcript message.",
    examples: ["conductor-cloud messages get message_123"],
    effect: "read",
    operationIds: ["message.get"],
    primaryOperationId: "message.get",
    acceptance: { argv: ["messages", "get", "message_0"] },
  },
  {
    path: "messages send",
    description: "Send a message to a remote session.",
    examples: [
      'conductor-cloud messages send --session session_123 --text "Run the tests"',
      "cat prompt.md | conductor-cloud messages send --session session_123 --stdin --wait",
    ],
    effect: "write",
    operationIds: ["session.messages.list", "message.create", "session.status.get"],
    primaryOperationId: "message.create",
    acceptance: {
      argv: [
        "messages",
        "send",
        "--session",
        "session_123",
        "--text",
        "quality prompt",
        "--wait",
        "--interval",
        "1ms",
      ],
      dryRunArgv: [
        "messages",
        "send",
        "--session",
        "session_123",
        "--text",
        "secret-prompt",
        "--dry-run",
      ],
    },
  },
  {
    path: "transcripts query",
    description: "Run read-only SQL against remote transcript data.",
    examples: [
      'conductor-cloud transcripts query --query "SELECT * FROM session_transcripts_view LIMIT 10"',
    ],
    effect: "read",
    operationIds: ["sql.query"],
    primaryOperationId: "sql.query",
    acceptance: {
      argv: [
        "transcripts",
        "query",
        "--query",
        "SELECT * FROM session_transcripts_view LIMIT 10",
      ],
    },
  },
  {
    path: "run",
    description: "Create a workspace, send a task, and wait for its final answer.",
    examples: [
      'conductor-cloud run --project project_123 --text "Summarize the repository"',
    ],
    effect: "workflow",
    operationIds: [
      "workspace.create",
      "workspace.status.get",
      "session.messages.list",
      "message.create",
      "session.status.get",
      "workspace.archive",
    ],
    acceptance: {
      argv: [
        "run",
        "--project",
        "project_123",
        "--text",
        "quality task",
        "--agent",
        "codex",
        "--interval",
        "1ms",
        "--archive-on-complete",
      ],
      dryRunArgv: [
        "run",
        "--project",
        "project_123",
        "--text",
        "secret-prompt",
        "--env-file",
        "<env-file>",
        "--dry-run",
      ],
    },
  },
  {
    path: "openapi",
    description: "Inspect the live Conductor Cloud OpenAPI document.",
    examples: ["conductor-cloud openapi", "conductor-cloud openapi --raw > openapi.json"],
    effect: "read",
    operationIds: [],
    acceptance: { argv: ["openapi"] },
  },
  {
    path: "version",
    description: "Print the conductor-cloud version.",
    examples: ["conductor-cloud version"],
    effect: "read",
    operationIds: [],
    acceptance: { argv: ["version"] },
  },
  {
    path: "help",
    description: "Show help for the CLI or a nested command.",
    examples: ["conductor-cloud help", "conductor-cloud help workspaces create"],
    effect: "read",
    operationIds: [],
    acceptance: {
      argv: ["help", "workspaces", "create"],
    },
  },
] satisfies readonly CommandContract[];

const registeredPaths = new WeakMap<object, string>();

export function configureRegisteredLeaves(program: Command): void {
  const configured = new Set<string>();
  for (const contract of commandContracts) {
    const command = findRegisteredCommand(program, contract.path.split(" "));
    if (command === undefined) {
      throw new Error(`Command contract has no registered leaf: ${contract.path}.`);
    }
    if (command.commands.length > 0) {
      throw new Error(`Command contract points to a command group: ${contract.path}.`);
    }
    command.description(contract.description);
    registeredPaths.set(command, contract.path);
    configured.add(contract.path);
  }

  const unconfigured = collectLeafPaths(program).filter((path) => !configured.has(path));
  if (unconfigured.length > 0) {
    throw new Error(
      `Registered leaves lack command contracts: ${unconfigured.join(", ")}.`,
    );
  }
}

export function registeredCommandPath(command: CommandUnknownOpts): string | undefined {
  return registeredPaths.get(command);
}

export function registeredHelp(command: CommandUnknownOpts, path: string): string {
  const base = command.helpInformation();
  const contract = commandContracts.find((candidate) => candidate.path === path);
  if (contract === undefined) {
    return base;
  }
  return `${base.trimEnd()}\n\nExamples:\n${examplesFor(path)}\n`;
}

function findRegisteredCommand(
  program: CommandUnknownOpts,
  path: readonly string[],
): CommandUnknownOpts | undefined {
  let current = program;
  for (const segment of path) {
    const next = current.commands.find((candidate) => candidate.name() === segment);
    if (next === undefined) {
      return undefined;
    }
    current = next;
  }
  return current;
}

function collectLeafPaths(
  command: CommandUnknownOpts,
  parents: readonly string[] = [],
): string[] {
  const leaves: string[] = [];
  for (const child of command.commands) {
    const path = [...parents, child.name()];
    if (child.commands.length === 0) {
      leaves.push(path.join(" "));
    } else {
      leaves.push(...collectLeafPaths(child, path));
    }
  }
  return leaves;
}

export function commandContract(path: string): CommandContract {
  const contract = commandContracts.find((candidate) => candidate.path === path);
  if (contract === undefined) {
    throw new Error(`Missing command contract for ${path}.`);
  }
  return contract;
}

export function apiOperationIds(): string[] {
  return commandContracts.flatMap((contract) =>
    contract.primaryOperationId === undefined ? [] : [contract.primaryOperationId],
  );
}

export function referencedOperationIds(): string[] {
  return [
    ...new Set(commandContracts.flatMap((contract) => contract.operationIds)),
  ].sort();
}

export type ApiOperationShape = {
  operationId: string;
  method: string;
  path: string;
};

export type OperationContractMismatch = {
  operationId: string;
  expected: string;
  actual: string;
};

export function compareOperationCoverage(liveOperations: readonly ApiOperationShape[]): {
  missing: string[];
  extra: string[];
  duplicates: string[];
  mismatches: OperationContractMismatch[];
} {
  const registered = apiOperationIds();
  const liveIds = liveOperations.map((operation) => operation.operationId);
  const live = new Set(liveIds);
  const registeredSet = new Set(registered);
  const duplicateIds = [registered, liveIds].flatMap((ids) =>
    ids.filter((id, index) => ids.indexOf(id) !== index),
  );
  const canonicalById: ReadonlyMap<
    string,
    (typeof conductorOperations)[ConductorOperationId]
  > = new Map(
    Object.values(conductorOperations).map((operation) => [
      operation.operationId,
      operation,
    ]),
  );
  const mismatches = liveOperations.flatMap((operation) => {
    const expectedOperation = canonicalById.get(operation.operationId);
    if (expectedOperation === undefined) {
      return [];
    }
    const expected = `${expectedOperation.method} ${expectedOperation.pathTemplate}`;
    const actual = `${operation.method} ${operation.path}`;
    return expected === actual
      ? []
      : [{ operationId: operation.operationId, expected, actual }];
  });
  return {
    missing: [...live].filter((id) => !registeredSet.has(id)).sort(),
    extra: [...registeredSet].filter((id) => !live.has(id)).sort(),
    duplicates: [...new Set(duplicateIds)].sort(),
    mismatches: mismatches.sort((left, right) =>
      left.operationId.localeCompare(right.operationId),
    ),
  };
}

export function examplesFor(path: string): string {
  return commandContract(path)
    .examples.map((example) => `  $ ${example}`)
    .join("\n");
}
