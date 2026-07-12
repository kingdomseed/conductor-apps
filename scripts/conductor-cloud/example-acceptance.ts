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
      if (follows) {
        await Bun.sleep(80);
        child.kill("SIGINT");
      }
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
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

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}
