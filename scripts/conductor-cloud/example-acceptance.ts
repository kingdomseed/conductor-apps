import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { commandContracts } from "../../apps/conductor-cli/src/registry.ts";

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

async function captureReadyFollowStream(
  child: {
    readonly stdout: ReadableStream<Uint8Array>;
    readonly exited: Promise<number>;
    kill(signal?: number | NodeJS.Signals): void;
  },
  context: string,
): Promise<string> {
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  try {
    while (completeLines(output).length === 0) {
      const chunk = await readWithTimeout(reader, context);
      if (chunk.done) {
        throw new Error(`Documented follow example for ${context} exited before output.`);
      }
      output += decoder.decode(chunk.value, { stream: true });
    }
    validateFollowLines(completeLines(output), context);
    child.kill("SIGINT");
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      output += decoder.decode(chunk.value, { stream: true });
    }
    output += decoder.decode();
  } catch (error) {
    child.kill("SIGINT");
    await child.exited;
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!output.endsWith("\n")) {
    throw new Error(`Documented follow example for ${context} emitted partial NDJSON.`);
  }
  validateFollowLines(output.slice(0, -1).split("\n"), context);
  return output;
}

function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  context: string,
): Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Documented follow example for ${context} produced no output.`));
    }, 5_000);
    reader.read().then(
      (result) => {
        clearTimeout(timeout);
        resolve(result);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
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
