import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export const repoRoot = resolve(import.meta.dir, "../..");

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly label?: string;
  readonly quiet?: boolean;
}

export interface RunResult {
  readonly exitCode: number;
  readonly durationMs: number;
}

export async function run(
  command: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const label = options.label ?? command.join(" ");
  if (!options.quiet) {
    console.log(`\n[conductor-cloud] ${label}`);
  }

  const startedAt = performance.now();
  const child = Bun.spawn([...command], {
    cwd: options.cwd ?? repoRoot,
    env: { ...process.env, ...options.env },
    stdin: "inherit",
    stdout: options.quiet ? "ignore" : "inherit",
    stderr: options.quiet ? "ignore" : "inherit",
  });
  const exitCode = await child.exited;
  return { exitCode, durationMs: Math.round(performance.now() - startedAt) };
}

export async function runOrThrow(
  command: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const result = await run(command, options);
  if (result.exitCode !== 0) {
    throw new Error(
      `${options.label ?? command[0] ?? "command"} exited ${result.exitCode}`,
    );
  }
  return result;
}

export async function capture(
  command: readonly string[],
  options: Omit<RunOptions, "quiet"> = {},
): Promise<string> {
  const child = Bun.spawn([...command], {
    cwd: options.cwd ?? repoRoot,
    env: { ...process.env, ...options.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (exitCode !== 0) {
    const diagnostic = stderr.trim().slice(0, 500);
    throw new Error(`${options.label ?? command[0] ?? "command"} failed: ${diagnostic}`);
  }
  return stdout;
}

export async function sha256File(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(resolve(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

export function utcArtifactStamp(date = new Date()): string {
  return date
    .toISOString()
    .replaceAll(":", "-")
    .replace(/\.\d{3}Z$/, "Z");
}
