import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { repoRoot } from "./lib.ts";

export function validateReleasePolicy(workflow: string, documentation: string): void {
  const requiredFragments = [
    '"$' + '{RELEASE_REF}" != "refs/heads/main"',
    "github.ref == 'refs/heads/main' && needs.prepare.outputs.publish == 'true'",
  ];
  for (const fragment of requiredFragments) {
    if (!workflow.includes(fragment)) {
      throw new Error(`Release workflow is missing its main-only guard: ${fragment}`);
    }
  }
  const protectedJobGuards = workflow.match(
    /github\.ref == 'refs\/heads\/main' && needs\.prepare\.outputs\.publish == 'true'/g,
  );
  if (protectedJobGuards?.length !== 2) {
    throw new Error("Signing and publication must each repeat the main-only guard.");
  }
  if (!documentation.includes("restrict deployment branches to\n`main` only")) {
    throw new Error("Release documentation must require a main-only environment policy.");
  }
}

async function main(): Promise<void> {
  const [workflow, documentation] = await Promise.all([
    readFile(
      join(repoRoot, ".github", "workflows", "conductor-cloud-release.yml"),
      "utf8",
    ),
    readFile(join(repoRoot, "docs", "conductor-cloud", "RELEASE.md"), "utf8"),
  ]);
  validateReleasePolicy(workflow, documentation);
  console.log("Conductor Cloud release policy: PASS");
}

if (import.meta.main) {
  await main();
}
