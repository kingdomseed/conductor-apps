import { createHash, randomBytes, randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { arch, platform } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { capture, repoRoot, sha256File, utcArtifactStamp, writeJson } from "./lib.ts";

interface StepResult {
  readonly name: string;
  readonly status: "pass" | "fail";
  readonly durationMs: number;
}

interface InvocationResult {
  readonly data: unknown;
  readonly durationMs: number;
}

class LiveStepError extends Error {
  constructor(readonly step: string) {
    super(`Live acceptance step failed: ${step}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function successData(output: string, step: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new LiveStepError(step);
  }
  if (!isRecord(parsed) || parsed.ok !== true || !("data" in parsed)) {
    throw new LiveStepError(step);
  }
  return parsed.data;
}

function requiredString(value: unknown, key: string, context: string): string {
  if (!isRecord(value)) {
    throw new Error(`${context} did not return ${key}.`);
  }
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) {
    throw new Error(`${context} did not return ${key}.`);
  }
  return field;
}

function firstListId(value: unknown, context: string): string {
  if (!isRecord(value) || !Array.isArray(value.data) || value.data.length === 0) {
    throw new Error(`${context} returned no records.`);
  }
  return requiredString(value.data[0], "id", context);
}

function findString(value: unknown, key: string): string | undefined {
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = findString(child, key);
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const field = value[key];
  if (typeof field === "string" && field.length > 0) {
    return field;
  }
  for (const child of Object.values(value)) {
    const found = findString(child, key);
    if (found) {
      return found;
    }
  }
  return undefined;
}

export function firstTranscriptMessageId(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.finalAnswer)) {
    throw new Error("Message send did not return final-answer transcript evidence.");
  }
  const messages = value.finalAnswer.messages;
  if (!Array.isArray(messages)) {
    throw new Error("Message send did not return final-answer transcript messages.");
  }
  for (const message of messages) {
    if (!isRecord(message)) {
      continue;
    }
    const id = message.id;
    if (typeof id === "string" && id.length > 0) {
      return id;
    }
  }
  throw new Error("Message send did not return a transcript message ID.");
}

function defaultBinaryPath(): string {
  const os = platform() === "darwin" ? "darwin" : platform() === "linux" ? "linux" : "";
  const cpu = arch() === "arm64" ? "arm64" : arch() === "x64" ? "x64" : "";
  if (!os || !cpu) {
    throw new Error(`Live acceptance is unsupported on ${platform()} ${arch()}.`);
  }
  const suffix = os === "linux" && cpu === "x64" ? "linux-x64-baseline" : `${os}-${cpu}`;
  return join(repoRoot, "dist", "conductor-cloud-release", `conductor-cloud-${suffix}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      binary: { type: "string", default: defaultBinaryPath() },
      execute: { type: "boolean", default: false },
      output: { type: "string" },
      repository: { type: "string" },
    },
    strict: true,
  });
  if (!values.execute) {
    throw new Error("Live acceptance requires the explicit --execute flag.");
  }
  if (!process.env.CONDUCTOR_API_KEY) {
    throw new Error("Live acceptance requires CONDUCTOR_API_KEY.");
  }
  const apiUrl = new URL(process.env.CONDUCTOR_API_URL ?? "https://api.conductor.build");
  if (apiUrl.protocol !== "https:") {
    throw new Error("Live acceptance requires an HTTPS CONDUCTOR_API_URL.");
  }

  const binary = resolve(values.binary ?? defaultBinaryPath());
  await access(binary);
  const repository =
    values.repository ?? (await capture(["git", "remote", "get-url", "origin"])).trim();
  if (!repository) {
    throw new Error("Live acceptance requires a repository URL.");
  }

  const commit = (await capture(["git", "rev-parse", "HEAD"])).trim();
  const proofPath =
    values.output ??
    join(
      repoRoot,
      ".context",
      "conductor-cloud-quality",
      `${utcArtifactStamp()}-${commit.slice(0, 12)}`,
      "live-acceptance.json",
    );
  const salt = randomBytes(32);
  const hashIdentifier = (value: string): string =>
    `sha256:${createHash("sha256").update(salt).update(value).digest("hex")}`;
  const steps: StepResult[] = [];
  let workspaceId: string | undefined;
  let recoveryName: string | undefined;
  let primaryFailure: unknown;
  let cleanupFailed = false;

  async function invoke(
    name: string,
    args: readonly string[],
  ): Promise<InvocationResult> {
    console.log(`[conductor-cloud live] ${name}`);
    const startedAt = performance.now();
    const child = Bun.spawn([binary, "--json", ...args], {
      cwd: repoRoot,
      env: process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const durationMs = Math.round(performance.now() - startedAt);
    if (exitCode !== 0) {
      steps.push({ name, status: "fail", durationMs });
      throw new LiveStepError(name);
    }
    const data = successData(stdout, name);
    steps.push({ name, status: "pass", durationMs });
    return { data, durationMs };
  }

  try {
    await invoke("identity", ["whoami"]);
    const projects = await invoke("projects-list", ["projects", "list", "--limit", "1"]);
    const projectId = firstListId(projects.data, "projects list");
    await invoke("project-get", ["projects", "get", projectId]);
    await invoke("project-workspaces-list", [
      "workspaces",
      "list",
      "--project",
      projectId,
      "--limit",
      "1",
    ]);

    const runId = randomUUID().slice(0, 8);
    recoveryName = `conductor-cloud-acceptance-${runId}`;
    const created = await invoke("workspace-create", [
      "workspaces",
      "create",
      "--repository",
      repository,
      "--name",
      recoveryName,
      "--session-name",
      "live-acceptance",
      "--agent",
      "codex",
    ]);
    workspaceId = requiredString(created.data, "workspaceId", "workspace create");
    const sessionId = requiredString(created.data, "sessionId", "workspace create");
    await invoke("workspace-wait", [
      "workspaces",
      "wait",
      workspaceId,
      "--timeout",
      "30m",
      "--interval",
      "2s",
    ]);
    await invoke("workspace-get", ["workspaces", "get", workspaceId]);
    recoveryName = `conductor-cloud-verified-${runId}`;
    await invoke("workspace-rename", [
      "workspaces",
      "rename",
      workspaceId,
      "--name",
      recoveryName,
    ]);
    await invoke("workspace-status", ["workspaces", "status", workspaceId]);
    await invoke("workspace-sessions-list", [
      "sessions",
      "list",
      "--workspace",
      workspaceId,
      "--all",
    ]);

    const sent = await invoke("message-send-wait", [
      "messages",
      "send",
      "--session",
      sessionId,
      "--text",
      "Do not modify files or run commands. Reply with exactly: live acceptance complete.",
      "--wait",
      "--timeout",
      "30m",
      "--interval",
      "2s",
    ]);
    const messageId = findString(sent.data, "messageId");
    if (!messageId) {
      throw new Error("Message send did not return messageId.");
    }
    const transcriptMessageId = firstTranscriptMessageId(sent.data);
    await invoke("message-get", ["messages", "get", transcriptMessageId]);
    await invoke("messages-list-after", [
      "messages",
      "list",
      "--session",
      sessionId,
      "--after",
      transcriptMessageId,
    ]);
    await invoke("session-wait", [
      "sessions",
      "wait",
      sessionId,
      "--timeout",
      "30m",
      "--interval",
      "2s",
    ]);
    await invoke("transcript-sql", [
      "transcripts",
      "query",
      "--query",
      "SELECT session_id FROM session_transcripts_view LIMIT 1",
    ]);

    const secondarySessionId = randomUUID();
    const secondary = await invoke("session-create", [
      "sessions",
      "create",
      "--workspace",
      workspaceId,
      "--session-id",
      secondarySessionId,
      "--name",
      "live-acceptance-cancel",
      "--agent",
      "codex",
    ]);
    const createdSessionId = requiredString(secondary.data, "id", "session create");
    await invoke("session-get", ["sessions", "get", createdSessionId]);
    await invoke("session-rename", [
      "sessions",
      "rename",
      createdSessionId,
      "--name",
      "live-acceptance-cancelled",
    ]);
    await invoke("session-status", ["sessions", "status", createdSessionId]);
    await invoke("session-cancel", ["sessions", "cancel", createdSessionId, "--yes"]);
  } catch (error) {
    primaryFailure = error;
  } finally {
    if (workspaceId) {
      try {
        await invoke("workspace-archive", [
          "workspaces",
          "archive",
          workspaceId,
          "--yes",
        ]);
      } catch {
        cleanupFailed = true;
        console.error(`Cleanup failed. Archive the workspace named ${recoveryName}.`);
      }
    }
  }

  const verdict = primaryFailure === undefined && !cleanupFailed ? "pass" : "fail";
  await writeJson(proofPath, {
    commit,
    binarySha256: await sha256File(binary),
    workspaceHash: workspaceId ? hashIdentifier(workspaceId) : undefined,
    steps,
    cleanup: cleanupFailed ? "failed" : workspaceId ? "archived" : "not-created",
    verdict,
  });
  console.log(`Live acceptance: ${verdict.toUpperCase()}`);
  if (primaryFailure !== undefined) {
    throw primaryFailure;
  }
  if (cleanupFailed) {
    throw new Error("Live acceptance cleanup failed.");
  }
}

if (import.meta.main) {
  await main();
}
