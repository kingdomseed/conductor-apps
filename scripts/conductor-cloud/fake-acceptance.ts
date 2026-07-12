import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { commandContracts } from "../../apps/conductor-cli/src/registry.ts";
import {
  conductorOperationIds,
  conductorOperations,
} from "../../packages/conductor-client/src/index.ts";
import {
  expectExit,
  expectSuccess,
  invoke,
  verifyErrorEnvelope,
} from "./compiled-invocation.ts";
import { verifyDocumentedExamples } from "./example-acceptance.ts";
import { startFakeApi } from "./fake-api.ts";
import { repoRoot } from "./lib.ts";

const expectedErrorExits: Readonly<Record<string, number>> = {
  auth_401: 4,
  auth_403: 4,
  missing_404: 3,
  conflict_409: 6,
  limited_429: 7,
  server_502: 5,
  server_504: 5,
  malformed: 5,
  schema_drift: 5,
};

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      binary: { type: "string", required: true },
      section: { type: "string", default: "all" },
    },
    strict: true,
  });
  const binary = resolve(values.binary ?? "");
  const section = values.section ?? "all";
  if (!["all", "contract", "runtime", "failures", "examples"].includes(section)) {
    throw new Error(`Unknown fake acceptance section: ${section}.`);
  }
  const fake = startFakeApi();
  const temporary = await mkdtemp(join(tmpdir(), "conductor-cloud-fake-"));
  const envFile = join(temporary, "env.json");
  await writeFile(envFile, '{"VISIBLE_NAME":"super-secret-value"}\n', { mode: 0o600 });
  const env = {
    ...process.env,
    CONDUCTOR_API_KEY: "fake-conductor-key",
    CONDUCTOR_API_URL: fake.baseUrl,
    CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: "1",
    CONDUCTOR_SESSION_ID: "quality-session-id",
  };

  try {
    if (section === "all" || section === "contract") {
      verifyRegistry();
      await verifyVersionAndHelp(binary, env);
      await verifyDryRuns(binary, env, envFile, fake.requests);
    }
    if (section === "all" || section === "runtime") {
      await verifyEveryLeaf(binary, env);
      verifyOperationTraffic(fake.requests);
    }
    if (section === "all" || section === "examples") {
      await verifyDocumentedExamples(binary, env, temporary);
    }
    if (section === "all" || section === "failures") {
      await verifyFailures(binary, env, fake.retryCounts);
      await verifyConfigurationAndTransport(binary, env);
      await verifyInterruption(binary, env);
    }
    console.log(
      `Compiled fake acceptance (${section}): PASS (${commandContracts.length} leaves, ` +
        `${conductorOperationIds.length} API operations)`,
    );
  } finally {
    fake.stop();
    await rm(temporary, { recursive: true, force: true });
  }
}

function verifyRegistry(): void {
  const paths = commandContracts.map((contract) => contract.path);
  if (new Set(paths).size !== paths.length) {
    throw new Error("Command registry contains duplicate paths.");
  }
  const primary = commandContracts.flatMap((contract) =>
    contract.primaryOperationId === undefined ? [] : [contract.primaryOperationId],
  );
  const operationIds = new Set<string>(conductorOperationIds);
  const missing = conductorOperationIds.filter((id) => !primary.includes(id));
  const extra = primary.filter((id) => !operationIds.has(id));
  const duplicates = primary.filter((id, index) => primary.indexOf(id) !== index);
  if (missing.length > 0 || extra.length > 0 || duplicates.length > 0) {
    throw new Error(
      `Registry coverage mismatch: missing=${missing.join(",")} ` +
        `extra=${extra.join(",")} duplicates=${duplicates.join(",")}`,
    );
  }
  for (const contract of commandContracts) {
    if (contract.examples.length === 0) {
      throw new Error(`${contract.path} has no examples.`);
    }
    for (const example of contract.examples) {
      if (!example.includes("conductor-cloud ")) {
        throw new Error(`${contract.path} has a non-executable example.`);
      }
    }
  }
}

async function verifyVersionAndHelp(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  await expectSuccess(await invoke(binary, ["--version"], env), "root version", true);
  const first = await invoke(binary, ["--help"], env);
  const second = await invoke(binary, ["--help"], env);
  await expectSuccess(first, "root help", true);
  await expectSuccess(second, "repeat root help", true);
  if (first.stdout !== second.stdout || first.stderr !== second.stderr) {
    throw new Error("Root help is not deterministic.");
  }
  for (const contract of commandContracts) {
    const result = await invoke(binary, [...contract.path.split(" "), "--help"], env);
    await expectSuccess(result, `help ${contract.path}`, true);
    if (!result.stdout.includes("Examples:")) {
      throw new Error(`${contract.path} help is missing examples.`);
    }
  }
}

async function verifyEveryLeaf(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const calls: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["whoami", ["whoami"]],
    ["doctor", ["doctor"]],
    ["projects list", ["projects", "list", "--all"]],
    ["projects get", ["projects", "get", "project_123"]],
    ["workspaces list", ["workspaces", "list", "--project", "project_123", "--all"]],
    ["workspaces create", ["workspaces", "create", "--project", "project_123"]],
    ["workspaces get", ["workspaces", "get", "workspace_123"]],
    ["workspaces rename", ["workspaces", "rename", "workspace_123", "--name", "renamed"]],
    ["workspaces archive", ["workspaces", "archive", "workspace_123", "--yes"]],
    ["workspaces status", ["workspaces", "status", "workspace_123"]],
    ["workspaces wait", ["workspaces", "wait", "workspace_123", "--interval", "1ms"]],
    ["sessions list", ["sessions", "list", "--workspace", "workspace_123", "--all"]],
    [
      "sessions create",
      ["sessions", "create", "--workspace", "workspace_123", "--agent", "codex"],
    ],
    ["sessions get", ["sessions", "get", "session_123"]],
    ["sessions rename", ["sessions", "rename", "session_123", "--name", "renamed"]],
    ["sessions status", ["sessions", "status", "session_123"]],
    ["sessions wait", ["sessions", "wait", "session_123", "--interval", "1ms"]],
    ["sessions cancel", ["sessions", "cancel", "session_123", "--yes"]],
    ["messages list", ["messages", "list", "--session", "session_123", "--all"]],
    ["messages get", ["messages", "get", "message_0"]],
    [
      "messages send",
      [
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
    ],
    [
      "transcripts query",
      ["transcripts", "query", "--query", "SELECT * FROM messages LIMIT 1"],
    ],
    [
      "run",
      [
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
    ],
    ["openapi", ["openapi"]],
    ["version", ["version"]],
    ["help", ["help", "workspaces", "create"]],
  ];
  const seen = new Set<string>();
  for (const [name, args] of calls) {
    const result = await invoke(binary, ["--json", ...args], env);
    await expectSuccess(result, name, name === "help");
    seen.add(name);
  }
  const absent = commandContracts
    .map((contract) => contract.path)
    .filter((path) => !seen.has(path));
  if (absent.length > 0) {
    throw new Error(`No compiled invocation for: ${absent.join(", ")}`);
  }

  const after = await invoke(
    binary,
    ["--json", "messages", "list", "--session", "session_123", "--after", "message_0"],
    env,
  );
  await expectSuccess(after, "messages after");
  const humanA = await invoke(binary, ["projects", "get", "project_123"], env);
  const humanB = await invoke(binary, ["projects", "get", "project_123"], env);
  await expectSuccess(humanA, "human output", true);
  await expectSuccess(humanB, "repeat human output", true);
  if (humanA.stdout !== humanB.stdout || humanA.stderr !== humanB.stderr) {
    throw new Error("Human output changed across identical non-TTY invocations.");
  }
}

async function verifyDryRuns(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
  envFile: string,
  requests: readonly string[],
): Promise<void> {
  const before = requests.length;
  const mutations: readonly (readonly string[])[] = [
    [
      "workspaces",
      "create",
      "--project",
      "project_123",
      "--env-file",
      envFile,
      "--dry-run",
    ],
    ["workspaces", "rename", "workspace_123", "--name", "secret-name", "--dry-run"],
    ["workspaces", "archive", "workspace_123", "--dry-run"],
    [
      "sessions",
      "create",
      "--workspace",
      "workspace_123",
      "--agent",
      "codex",
      "--dry-run",
    ],
    ["sessions", "rename", "session_123", "--name", "secret-name", "--dry-run"],
    ["sessions", "cancel", "session_123", "--dry-run"],
    [
      "messages",
      "send",
      "--session",
      "session_123",
      "--text",
      "secret-prompt",
      "--dry-run",
    ],
    [
      "run",
      "--project",
      "project_123",
      "--text",
      "secret-prompt",
      "--env-file",
      envFile,
      "--dry-run",
    ],
  ];
  for (const args of mutations) {
    const result = await invoke(binary, ["--json", ...args], env);
    await expectSuccess(result, `dry-run ${args.slice(0, 2).join(" ")}`);
    if (
      result.stdout.includes("secret-prompt") ||
      result.stdout.includes("super-secret-value") ||
      result.stdout.includes("fake-conductor-key")
    ) {
      throw new Error("Dry-run output exposed sensitive content.");
    }
  }
  if (requests.length !== before) {
    throw new Error("A dry-run sent a network request.");
  }
  const archive = await invoke(
    binary,
    ["--json", "workspaces", "archive", "workspace_123"],
    env,
  );
  await expectExit(archive, 2, "archive confirmation");
  const cancel = await invoke(
    binary,
    ["--json", "sessions", "cancel", "session_123"],
    env,
  );
  await expectExit(cancel, 2, "cancel confirmation");
}

async function verifyFailures(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
  retryCounts: ReadonlyMap<string, number>,
): Promise<void> {
  for (const [id, exitCode] of Object.entries(expectedErrorExits)) {
    const result = await invoke(binary, ["--json", "projects", "get", id], env);
    await expectExit(result, exitCode, id);
    verifyErrorEnvelope(result.stdout, id);
  }
  for (const status of [429, 502, 503, 504]) {
    const id = `retry_${status}`;
    const startedAt = performance.now();
    const retried = await invoke(binary, ["--json", "projects", "get", id], env);
    const durationMs = performance.now() - startedAt;
    await expectSuccess(retried, `safe GET retry ${status}`);
    if (retryCounts.get(id) !== 3) {
      throw new Error(`Safe GET ${status} did not make exactly three attempts.`);
    }
    if (status === 429 && durationMs < 90) {
      throw new Error("Retry-After delay was not honored for HTTP 429.");
    }
  }
  const mutation = await invoke(
    binary,
    [
      "--json",
      "sessions",
      "create",
      "--workspace",
      "workspace_123",
      "--agent",
      "codex",
      "--name",
      "mutation_503",
    ],
    env,
  );
  await expectExit(mutation, 5, "mutation retry safety");
  if (retryCounts.get("mutation_503") !== 1) {
    throw new Error("A mutation was retried automatically.");
  }
  const timeout = await invoke(
    binary,
    ["--json", "--request-timeout", "50ms", "projects", "get", "slow_timeout"],
    env,
  );
  await expectExit(timeout, 8, "request timeout");
  const usage = await invoke(
    binary,
    [
      "--json",
      "workspaces",
      "create",
      "--project",
      "a",
      "--repository",
      "https://example.invalid/a",
    ],
    env,
  );
  await expectExit(usage, 2, "exclusive options");
}

async function verifyConfigurationAndTransport(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const missingKeyEnv = { ...env, CONDUCTOR_API_KEY: undefined };
  await expectExit(
    await invoke(binary, ["--json", "whoami"], missingKeyEnv),
    10,
    "missing key",
  );
  const insecureEnv = {
    ...env,
    CONDUCTOR_ALLOW_INSECURE_HTTP_FOR_TESTS: undefined,
  };
  await expectExit(
    await invoke(binary, ["--json", "whoami"], insecureEnv),
    10,
    "insecure URL",
  );
  const transportEnv = {
    ...env,
    CONDUCTOR_API_URL: "http://127.0.0.1:1",
    CONDUCTOR_REQUEST_TIMEOUT_MS: "50",
  };
  await expectExit(
    await invoke(binary, ["--json", "whoami"], transportEnv),
    8,
    "transport",
  );
}

async function verifyInterruption(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const child = Bun.spawn(
    [
      binary,
      "--json",
      "messages",
      "list",
      "--session",
      "session_123",
      "--follow",
      "--interval",
      "10ms",
    ],
    { cwd: repoRoot, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  await Bun.sleep(80);
  child.kill("SIGINT");
  const exitCode = await child.exited;
  await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exitCode !== 130) {
    throw new Error(`Follow interruption exited ${exitCode}; expected 130.`);
  }
}

function verifyOperationTraffic(requests: readonly string[]): void {
  for (const operation of Object.values(conductorOperations)) {
    const staticPrefix = operation.pathTemplate.split("{")[0] ?? operation.pathTemplate;
    if (
      !requests.some((request) =>
        request.startsWith(`${operation.method} ${staticPrefix}`),
      )
    ) {
      throw new Error(`No fake-server traffic observed for ${operation.operationId}.`);
    }
  }
}

await main();
