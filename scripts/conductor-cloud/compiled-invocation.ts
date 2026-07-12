import { repoRoot } from "./lib.ts";

export type Invocation = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export async function invoke(
  binary: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<Invocation> {
  const child = Bun.spawn([binary, ...args], {
    cwd: repoRoot,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

export function expectSuccess(
  result: Invocation,
  context: string,
  rawOutput = false,
): void {
  if (result.exitCode !== 0) {
    throw new Error(
      `${context} exited ${result.exitCode}: ` +
        `${result.stderr.slice(0, 200)} ${result.stdout.slice(0, 400)}`,
    );
  }
  if (!rawOutput) {
    const parsed: unknown = JSON.parse(result.stdout);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Reflect.get(parsed, "ok") !== true
    ) {
      throw new Error(`${context} did not emit one success envelope.`);
    }
  }
  if (result.stderr.length !== 0) {
    throw new Error(`${context} wrote unexpected stderr.`);
  }
}

export function expectExit(result: Invocation, exitCode: number, context: string): void {
  if (result.exitCode !== exitCode) {
    throw new Error(`${context} exited ${result.exitCode}; expected ${exitCode}.`);
  }
}

export function verifyErrorEnvelope(output: string, context: string): void {
  const parsed: unknown = JSON.parse(output);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Reflect.get(parsed, "ok") !== false ||
    typeof Reflect.get(parsed, "error") !== "object"
  ) {
    throw new Error(`${context} did not emit one failure envelope.`);
  }
}
