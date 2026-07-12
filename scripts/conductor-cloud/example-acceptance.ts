import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { commandContracts } from "../../apps/conductor-cli/src/registry.ts";
import type { Invocation } from "./compiled-invocation.ts";

type FollowChild = {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  kill(signal?: number | NodeJS.Signals): void;
};

type ExampleChild = FollowChild & {
  readonly stderr: ReadableStream<Uint8Array>;
};

export type ExampleCaptureTimeouts = {
  readonly readyReadMs: number;
  readonly drainReadMs: number;
  readonly drainTotalMs: number;
  readonly exitMs: number;
  readonly nonFollowTotalMs: number;
};

const DEFAULT_EXAMPLE_TIMEOUTS: ExampleCaptureTimeouts = {
  readyReadMs: 5_000,
  drainReadMs: 500,
  drainTotalMs: 2_000,
  exitMs: 1_000,
  nonFollowTotalMs: 10_000,
};

export async function verifyDocumentedExamples(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<void> {
  await writeFile(join(cwd, "prompt.md"), "documented stdin example\n", { mode: 0o600 });
  for (const contract of commandContracts) {
    for (const example of contract.examples) {
      const shellCommand = example.replace(/\bconductor-cloud\b/, shellQuote(binary));
      const follows = example.includes(" --follow");
      const executableCommand = follows ? `exec ${shellCommand}` : shellCommand;
      const child = Bun.spawn(["/bin/sh", "-c", executableCommand], {
        cwd,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      let stdout: string;
      let stderr: string;
      let exitCode: number;
      if (follows) {
        const stderrPromise = new Response(child.stderr).text();
        stdout = await captureReadyFollowStream(child, contract.path);
        [exitCode, stderr] = await Promise.all([child.exited, stderrPromise]);
      } else {
        ({ stdout, stderr, exitCode } = await captureNonFollowProcess(
          child,
          contract.path,
        ));
      }
      const expected = follows ? 130 : 0;
      if (exitCode !== expected) {
        throw new Error(
          `Documented example for ${contract.path} exited ${exitCode}; ` +
            `expected ${expected}: ${stderr.slice(0, 160)}`,
        );
      }
      if (expected === 0 && stdout.length === 0 && !example.includes("> openapi.json")) {
        throw new Error(`Documented example for ${contract.path} produced no output.`);
      }
    }
  }
}

export async function captureNonFollowProcess(
  child: ExampleChild,
  context: string,
  timeouts: ExampleCaptureTimeouts = DEFAULT_EXAMPLE_TIMEOUTS,
): Promise<Invocation> {
  const completion = Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const result = await valueWithin(completion, timeouts.nonFollowTotalMs);
  if (result.kind === "value") {
    const [stdout, stderr, exitCode] = result.value;
    return { stdout, stderr, exitCode };
  }
  const error =
    result.kind === "error"
      ? result.error
      : new Error(`Documented example for ${context} timed out.`);
  await terminateChild(child, completion, context, timeouts.exitMs, "SIGTERM", error);
  throw error;
}

export async function captureReadyFollowStream(
  child: FollowChild,
  context: string,
  timeouts: ExampleCaptureTimeouts = DEFAULT_EXAMPLE_TIMEOUTS,
): Promise<string> {
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let readTimedOut = false;
  try {
    while (completeLines(output).length === 0) {
      const chunk = await valueWithin(reader.read(), timeouts.readyReadMs);
      if (chunk.kind === "timeout") {
        readTimedOut = true;
        throw new Error(`Documented follow example for ${context} produced no output.`);
      }
      if (chunk.kind === "error") {
        throw chunk.error;
      }
      if (chunk.value.done) {
        throw new Error(`Documented follow example for ${context} exited before output.`);
      }
      output += decoder.decode(chunk.value.value, { stream: true });
    }
    validateFollowLines(completeLines(output), context);
    child.kill("SIGINT");
    const drainDeadline = performance.now() + timeouts.drainTotalMs;
    while (true) {
      const remainingMs = drainDeadline - performance.now();
      if (remainingMs <= 0) {
        throw new Error(
          `Documented follow example for ${context} did not close stdout after SIGINT.`,
        );
      }
      const chunk = await valueWithin(
        reader.read(),
        Math.min(timeouts.drainReadMs, remainingMs),
      );
      if (chunk.kind === "timeout") {
        readTimedOut = true;
        throw new Error(
          `Documented follow example for ${context} did not close stdout after SIGINT.`,
        );
      }
      if (chunk.kind === "error") {
        throw chunk.error;
      }
      if (chunk.value.done) {
        break;
      }
      output += decoder.decode(chunk.value.value, { stream: true });
    }
    output += decoder.decode();
    if (!(await settlesWithin(child.exited, timeouts.exitMs))) {
      throw new Error(
        `Documented follow example for ${context} did not exit after SIGINT.`,
      );
    }
  } catch (error) {
    await terminateChild(child, child.exited, context, timeouts.exitMs, "SIGKILL", error);
    throw error;
  } finally {
    if (!readTimedOut) {
      reader.releaseLock();
    }
  }
  if (!output.endsWith("\n")) {
    throw new Error(`Documented follow example for ${context} emitted partial NDJSON.`);
  }
  validateFollowLines(output.slice(0, -1).split("\n"), context);
  return output;
}

function valueWithin<Value>(
  promise: Promise<Value>,
  timeoutMs: number,
): Promise<
  | { readonly kind: "value"; readonly value: Value }
  | { readonly kind: "error"; readonly error: unknown }
  | { readonly kind: "timeout" }
> {
  return new Promise((resolve) => {
    const timeout = setTimeout(
      () => {
        resolve({ kind: "timeout" });
      },
      Math.max(0, timeoutMs),
    );
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve({ kind: "value", value });
      },
      (error: unknown) => {
        clearTimeout(timeout);
        resolve({ kind: "error", error });
      },
    );
  });
}

function settlesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return valueWithin(promise, timeoutMs).then((result) => result.kind !== "timeout");
}

async function terminateChild(
  child: FollowChild,
  completion: Promise<unknown>,
  context: string,
  timeoutMs: number,
  firstSignal: "SIGTERM" | "SIGKILL",
  cause: unknown,
): Promise<void> {
  child.kill(firstSignal);
  if (await settlesWithin(completion, timeoutMs)) {
    return;
  }
  if (firstSignal !== "SIGKILL") {
    child.kill("SIGKILL");
    if (await settlesWithin(completion, timeoutMs)) {
      return;
    }
  }
  throw new Error(`Documented example for ${context} did not terminate.`, { cause });
}

function completeLines(output: string): string[] {
  const boundary = output.lastIndexOf("\n");
  return boundary < 0 ? [] : output.slice(0, boundary).split("\n");
}

function validateFollowLines(lines: readonly string[], context: string): void {
  if (lines.length === 0) {
    throw new Error(`Documented follow example for ${context} emitted no NDJSON.`);
  }
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`Documented follow example for ${context} emitted invalid NDJSON.`);
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      Reflect.get(parsed, "ok") !== true ||
      !Reflect.has(parsed, "data")
    ) {
      throw new Error(
        `Documented follow example for ${context} emitted an invalid envelope.`,
      );
    }
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}
