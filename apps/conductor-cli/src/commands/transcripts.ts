import type { Command } from "@commander-js/extra-typings";
import { readExclusiveText } from "../input.ts";
import { examplesFor } from "../registry.ts";
import type { CliRuntime } from "../runtime.ts";
import { result } from "./common.ts";

export function registerTranscriptCommands(program: Command, runtime: CliRuntime): void {
  const transcripts = program
    .command("transcripts")
    .description("Query remote transcript data.");

  transcripts
    .command("query")
    .description("Run read-only SQL against remote transcript data.")
    .option("--query <sql>", "SQL query text.")
    .option("--file <path>", "Read SQL from a file.")
    .option("--stdin", "Read SQL from stdin.")
    .addHelpText("after", `\nExamples:\n${examplesFor("transcripts query")}`)
    .action(async (options) => {
      await runtime.execute("transcripts query", async () => {
        const query = await readExclusiveText(
          {
            ...(options.query === undefined ? {} : { text: options.query }),
            ...(options.file === undefined ? {} : { file: options.file }),
            ...(options.stdin === true ? { stdin: true } : {}),
          },
          runtime.io,
          "query",
          runtime.signal,
        );
        const data = await runtime.client().transcripts.query({ query });
        return result("transcripts query", data, ["rowCount", "truncated", "rows"]);
      });
    });
}
