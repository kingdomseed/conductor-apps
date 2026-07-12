export type CommandEffect = "read" | "write" | "destructive" | "workflow";

export type CommandContract = {
  path: string;
  description: string;
  examples: readonly string[];
  effect: CommandEffect;
  /** Operations this command can execute, including conditional workflow legs. */
  operationIds: readonly string[];
  /** Direct one-to-one API mapping, used for bidirectional OpenAPI coverage. */
  primaryOperationId?: string;
};

export const commandContracts = [
  {
    path: "whoami",
    description: "Show the authenticated Conductor Cloud identity.",
    examples: ["conductor-cloud whoami", "conductor-cloud --json whoami"],
    effect: "read",
    operationIds: ["me.get"],
    primaryOperationId: "me.get",
  },
  {
    path: "doctor",
    description: "Check remote configuration, API reachability, and authentication.",
    examples: ["conductor-cloud doctor"],
    effect: "read",
    operationIds: ["me.get"],
  },
  {
    path: "projects list",
    description: "List accessible Conductor Cloud projects.",
    examples: ["conductor-cloud projects list", "conductor-cloud projects list --all"],
    effect: "read",
    operationIds: ["projects.list"],
    primaryOperationId: "projects.list",
  },
  {
    path: "projects get",
    description: "Get one Conductor Cloud project.",
    examples: ["conductor-cloud projects get project_123"],
    effect: "read",
    operationIds: ["project.get"],
    primaryOperationId: "project.get",
  },
  {
    path: "workspaces list",
    description: "List workspaces belonging to a project.",
    examples: ["conductor-cloud workspaces list --project project_123 --all"],
    effect: "read",
    operationIds: ["project.workspaces.list"],
    primaryOperationId: "project.workspaces.list",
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
  },
  {
    path: "workspaces get",
    description: "Get a remote workspace.",
    examples: ["conductor-cloud workspaces get workspace_123"],
    effect: "read",
    operationIds: ["workspace.get"],
    primaryOperationId: "workspace.get",
  },
  {
    path: "workspaces rename",
    description: "Rename a remote workspace.",
    examples: ["conductor-cloud workspaces rename workspace_123 --name nightly-run"],
    effect: "write",
    operationIds: ["workspace.rename"],
    primaryOperationId: "workspace.rename",
  },
  {
    path: "workspaces archive",
    description: "Archive a remote workspace.",
    examples: ["conductor-cloud workspaces archive workspace_123 --yes"],
    effect: "destructive",
    operationIds: ["workspace.archive"],
    primaryOperationId: "workspace.archive",
  },
  {
    path: "workspaces status",
    description: "Get remote workspace lifecycle status.",
    examples: ["conductor-cloud workspaces status workspace_123"],
    effect: "read",
    operationIds: ["workspace.status.get"],
    primaryOperationId: "workspace.status.get",
  },
  {
    path: "workspaces wait",
    description: "Wait for a remote workspace to become ready.",
    examples: ["conductor-cloud workspaces wait workspace_123 --timeout 30m"],
    effect: "read",
    operationIds: ["workspace.status.get"],
  },
  {
    path: "sessions list",
    description: "List sessions belonging to a remote workspace.",
    examples: ["conductor-cloud sessions list --workspace workspace_123 --all"],
    effect: "read",
    operationIds: ["workspace.sessions.list"],
    primaryOperationId: "workspace.sessions.list",
  },
  {
    path: "sessions create",
    description: "Create a session in a remote workspace.",
    examples: ["conductor-cloud sessions create --workspace workspace_123 --agent codex"],
    effect: "write",
    operationIds: ["session.create"],
    primaryOperationId: "session.create",
  },
  {
    path: "sessions get",
    description: "Get a remote session.",
    examples: ["conductor-cloud sessions get session_123"],
    effect: "read",
    operationIds: ["session.get"],
    primaryOperationId: "session.get",
  },
  {
    path: "sessions rename",
    description: "Rename a remote session.",
    examples: ["conductor-cloud sessions rename session_123 --name implementation"],
    effect: "write",
    operationIds: ["session.rename"],
    primaryOperationId: "session.rename",
  },
  {
    path: "sessions status",
    description: "Get remote session execution status.",
    examples: ["conductor-cloud sessions status session_123"],
    effect: "read",
    operationIds: ["session.status.get"],
    primaryOperationId: "session.status.get",
  },
  {
    path: "sessions wait",
    description: "Wait for a remote session to become idle.",
    examples: ["conductor-cloud sessions wait session_123 --timeout 30m"],
    effect: "read",
    operationIds: ["session.status.get"],
  },
  {
    path: "sessions cancel",
    description: "Cancel queued or active work in a remote session.",
    examples: ["conductor-cloud sessions cancel session_123 --yes"],
    effect: "destructive",
    operationIds: ["session.cancel"],
    primaryOperationId: "session.cancel",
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
  },
  {
    path: "messages get",
    description: "Get one remote transcript message.",
    examples: ["conductor-cloud messages get message_123"],
    effect: "read",
    operationIds: ["message.get"],
    primaryOperationId: "message.get",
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
  },
  {
    path: "transcripts query",
    description: "Run read-only SQL against remote transcript data.",
    examples: [
      'conductor-cloud transcripts query --query "SELECT * FROM messages LIMIT 10"',
    ],
    effect: "read",
    operationIds: ["sql.query"],
    primaryOperationId: "sql.query",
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
  },
  {
    path: "openapi",
    description: "Inspect the live Conductor Cloud OpenAPI document.",
    examples: ["conductor-cloud openapi", "conductor-cloud openapi --raw > openapi.json"],
    effect: "read",
    operationIds: [],
  },
  {
    path: "version",
    description: "Print the conductor-cloud version.",
    examples: ["conductor-cloud version"],
    effect: "read",
    operationIds: [],
  },
  {
    path: "help",
    description: "Show help for the CLI or a nested command.",
    examples: ["conductor-cloud help", "conductor-cloud help workspaces create"],
    effect: "read",
    operationIds: [],
  },
] satisfies readonly CommandContract[];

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

export function compareOperationCoverage(liveOperationIds: readonly string[]): {
  missing: string[];
  extra: string[];
  duplicates: string[];
} {
  const registered = apiOperationIds();
  const live = new Set(liveOperationIds);
  const registeredSet = new Set(registered);
  return {
    missing: [...live].filter((id) => !registeredSet.has(id)).sort(),
    extra: [...registeredSet].filter((id) => !live.has(id)).sort(),
    duplicates: [...registeredSet]
      .filter((id) => registered.filter((candidate) => candidate === id).length > 1)
      .sort(),
  };
}

export function examplesFor(path: string): string {
  return commandContract(path)
    .examples.map((example) => `  $ ${example}`)
    .join("\n");
}
