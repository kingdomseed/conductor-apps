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
import {
  startFakeApi,
  TERMINAL_CONTROL_ERROR_ID,
  TERMINAL_CONTROL_PROJECT_ID,
  TERMINAL_CONTROL_PROJECT_NAME,
} from "./fake-api.ts";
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
    const commandSegments = contract.path.split(" ");
    if (
      contract.acceptance.argv.slice(0, commandSegments.length).join(" ") !==
      contract.path
    ) {
      throw new Error(`${contract.path} acceptance recipe invokes another command.`);
    }
    if (contract.effect !== "read" && contract.acceptance.dryRunArgv === undefined) {
      throw new Error(`${contract.path} has no dry-run acceptance recipe.`);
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
  for (const path of [
    [],
    ["projects"],
    ["workspaces"],
    ["sessions"],
    ["messages"],
    ["transcripts"],
  ]) {
    const label = path.length === 0 ? "root" : path.join(" ");
    const human = await invoke(binary, path, env);
    const repeatedHuman = await invoke(binary, path, env);
    expectSuccess(human, `implicit help ${label}`, true);
    expectSuccess(repeatedHuman, `repeat implicit help ${label}`, true);
    if (!human.stdout.includes("Commands:") || human.stdout.includes("outputHelp")) {
      throw new Error(`Implicit help for ${label} is not actionable.`);
    }
    if (human.stdout !== repeatedHuman.stdout || human.stderr !== repeatedHuman.stderr) {
      throw new Error(`Implicit help for ${label} is not deterministic.`);
    }
    const json = await invoke(binary, ["--json", ...path], env);
    const repeatedJson = await invoke(binary, ["--json", ...path], env);
    expectSuccess(json, `JSON implicit help ${label}`);
    expectSuccess(repeatedJson, `repeat JSON implicit help ${label}`);
    if (json.stdout.includes("outputHelp")) {
      throw new Error(`JSON implicit help for ${label} exposed Commander internals.`);
    }
    if (json.stdout !== repeatedJson.stdout || json.stderr !== repeatedJson.stderr) {
      throw new Error(`JSON implicit help for ${label} is not deterministic.`);
    }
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
  for (const contract of commandContracts) {
    const result = await invoke(binary, ["--json", ...contract.acceptance.argv], env);
    await expectSuccess(result, contract.path);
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

  const hostileHuman = await invoke(
    binary,
    ["projects", "get", TERMINAL_CONTROL_PROJECT_ID],
    env,
  );
  await expectSuccess(hostileHuman, "terminal-safe human output", true);
  if (
    hasUnsafeTerminalControl(hostileHuman.stdout) ||
    hostileHuman.stdout.includes("\u001b]52;")
  ) {
    throw new Error("Human output preserved a hosted terminal control sequence.");
  }
  const hostileJson = await invoke(
    binary,
    ["--json", "projects", "get", TERMINAL_CONTROL_PROJECT_ID],
    env,
  );
  await expectSuccess(hostileJson, "lossless terminal-control JSON");
  const hostileEnvelope: unknown = JSON.parse(hostileJson.stdout);
  const hostileData =
    typeof hostileEnvelope === "object" && hostileEnvelope !== null
      ? Reflect.get(hostileEnvelope, "data")
      : undefined;
  if (
    typeof hostileData !== "object" ||
    hostileData === null ||
    Reflect.get(hostileData, "name") !== TERMINAL_CONTROL_PROJECT_NAME
  ) {
    throw new Error("JSON output did not preserve the hosted terminal-control string.");
  }
}

function hasUnsafeTerminalControl(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (character !== "\n" && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))) {
      return true;
    }
  }
  return false;
}

async function verifyDryRuns(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
  envFile: string,
  requests: readonly string[],
): Promise<void> {
  const before = requests.length;
  const mutations = commandContracts.flatMap((contract) =>
    contract.acceptance.dryRunArgv === undefined ? [] : [contract.acceptance.dryRunArgv],
  );
  for (const recipe of mutations) {
    const args = recipe.map((argument) =>
      argument === "<env-file>" ? envFile : argument,
    );
    const result = await invoke(binary, ["--json", ...args], env);
    await expectSuccess(result, `dry-run ${args.slice(0, 2).join(" ")}`);
    const repeat = await invoke(binary, ["--json", ...args], env);
    await expectSuccess(repeat, `repeat dry-run ${args.slice(0, 2).join(" ")}`);
    if (repeat.stdout !== result.stdout || repeat.stderr !== result.stderr) {
      throw new Error("Dry-run output changed across identical invocations.");
    }
    if (
      result.stdout.includes("secret-prompt") ||
      result.stdout.includes("super-secret-value") ||
      result.stdout.includes("fake-conductor-key")
    ) {
      throw new Error("Dry-run output exposed sensitive content.");
    }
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
  if (requests.length !== before) {
    throw new Error("A dry-run or unconfirmed destructive action sent a request.");
  }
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
  const hostileError = await invoke(
    binary,
    ["projects", "get", TERMINAL_CONTROL_ERROR_ID],
    env,
  );
  await expectExit(hostileError, 5, "terminal-safe human error");
  if (
    hasUnsafeTerminalControl(hostileError.stderr) ||
    hostileError.stderr.includes("\u001b]52;")
  ) {
    throw new Error("Human error output preserved a hosted terminal control sequence.");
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
    if (!requests.some((request) => requestMatchesOperation(request, operation))) {
      throw new Error(`No fake-server traffic observed for ${operation.operationId}.`);
    }
  }
}

function requestMatchesOperation(
  request: string,
  operation: { readonly method: string; readonly pathTemplate: string },
): boolean {
  const separator = request.indexOf(" ");
  if (separator < 0 || request.slice(0, separator) !== operation.method) {
    return false;
  }
  const target = request.slice(separator + 1);
  const pathname = target.split("?", 1)[0];
  if (pathname === undefined) {
    return false;
  }
  const actualSegments = pathname.split("/");
  const templateSegments = operation.pathTemplate.split("/");
  return (
    actualSegments.length === templateSegments.length &&
    templateSegments.every((segment, index) => {
      const actual = actualSegments[index];
      return segment.startsWith("{") && segment.endsWith("}")
        ? actual !== undefined && actual.length > 0
        : actual === segment;
    })
  );
}

await main();
