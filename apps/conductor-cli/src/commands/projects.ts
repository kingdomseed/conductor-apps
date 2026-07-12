import type { Command } from "@commander-js/extra-typings";
import { listWithAll } from "../pagination.ts";
import { examplesFor } from "../registry.ts";
import type { CliRuntime } from "../runtime.ts";
import {
  listResult,
  nonNegativeInteger,
  optionalPageOptions,
  positiveInteger,
  result,
} from "./common.ts";

export function registerProjectCommands(program: Command, runtime: CliRuntime): void {
  const projects = program.command("projects").description("Manage remote projects.");

  projects
    .command("list")
    .description("List accessible Conductor Cloud projects.")
    .option("--limit <count>", "Maximum items per page.", positiveInteger)
    .option("--offset <count>", "Zero-based result offset.", nonNegativeInteger)
    .option("--all", "Fetch all pages, bounded to 10,000 items.")
    .addHelpText("after", `\nExamples:\n${examplesFor("projects list")}`)
    .action(async (options) => {
      await runtime.execute("projects list", async () => {
        const pageOptions = optionalPageOptions(options);
        const data = await listWithAll(pageOptions, (page) =>
          runtime.client().projects.list(page),
        );
        return listResult("projects list", data, ["id", "name", "gitRemote"]);
      });
    });

  projects
    .command("get")
    .description("Get one Conductor Cloud project.")
    .argument("<project-id>", "Project ID.")
    .addHelpText("after", `\nExamples:\n${examplesFor("projects get")}`)
    .action(async (projectId) => {
      await runtime.execute("projects get", async () => {
        const data = await runtime.client().projects.get({ projectId });
        return result("projects get", data, ["id", "name", "gitRemote"]);
      });
    });
}
