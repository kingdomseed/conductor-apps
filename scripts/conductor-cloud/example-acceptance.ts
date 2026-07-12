import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { commandContracts } from "../../apps/conductor-cli/src/registry.ts";

type FollowChild = {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  kill(signal?: number | NodeJS.Signals): void;
};

export type FollowCaptureTimeouts = {
  readonly readyReadMs: number;
  readonly drainReadMs: number;
  readonly drainTotalMs: number;
  readonly exitMs: number;
};

const DEFAULT_FOLLOW_TIMEOUTS: FollowCaptureTimeouts = {
  readyReadMs: 5_000,
  drainReadMs: 500,
  drainTotalMs: 2_000,
  exitMs: 1_000,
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
      const stderrPromise = new Response(child.stderr).text();
      let stdout: string;
      if (follows) {
        stdout = await captureReadyFollowStream(child, contract.path);
      } else {
        stdout = await new Response(child.stdout).text();
      }
      const [exitCode, stderr] = await Promise.all([child.exited, stderrPromise]);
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

export async function captureReadyFollowStream(
  child: FollowChild,
  context: string,
  timeouts: FollowCaptureTimeouts = DEFAULT_FOLLOW_TIMEOUTS,
): Promise<string> {
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let readTimedOut = false;
  try {
    while (completeLines(output).length === 0) {
      const chunk = await readWithTimeout(reader, timeouts.readyReadMs);
      if (chunk.kind === "timeout") {
        readTimedOut = true;
        throw new Error(`Documented follow example for ${context} produced no output.`);
      }
      if (chunk.result.done) {
        throw new Error(`Documented follow example for ${context} exited before output.`);
      }
      output += decoder.decode(chunk.result.value, { stream: true });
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
      const chunk = await readWithTimeout(
        reader,
        Math.min(timeouts.drainReadMs, remainingMs),
      );
      if (chunk.kind === "timeout") {
        readTimedOut = true;
        throw new Error(
          `Documented follow example for ${context} did not close stdout after SIGINT.`,
        );
      }
      if (chunk.result.done) {
        break;
      }
      output += decoder.decode(chunk.result.value, { stream: true });
    }
    output += decoder.decode();
    if (!(await settlesWithin(child.exited, timeouts.exitMs))) {
      throw new Error(
        `Documented follow example for ${context} did not exit after SIGINT.`,
      );
    }
  } catch (error) {
    child.kill("SIGKILL");
    if (!(await settlesWithin(child.exited, timeouts.exitMs))) {
      throw new Error(
        `Documented follow example for ${context} did not exit after SIGKILL.`,
        { cause: error },
      );
    }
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

function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
): Promise<
  | {
      readonly kind: "read";
      readonly result: Awaited<
        ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>
      >;
    }
  | { readonly kind: "timeout" }
> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => {
        resolve({ kind: "timeout" });
      },
      Math.max(0, timeoutMs),
    );
    reader.read().then(
      (result) => {
        clearTimeout(timeout);
        resolve({ kind: "read", result });
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

function settlesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), Math.max(0, timeoutMs));
    const settle = (): void => {
      clearTimeout(timeout);
      resolve(true);
    };
    promise.then(settle, settle);
  });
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
