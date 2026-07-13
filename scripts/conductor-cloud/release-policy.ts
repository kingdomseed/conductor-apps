import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { repoRoot } from "./lib.ts";

type Mapping = Record<string, unknown>;

const PROTECTED_GUARD =
  "github.ref == 'refs/heads/main' && needs.prepare.outputs.publish == 'true'";
const PUBLIC_ARTIFACTS: readonly string[] = [
  "release/conductor-cloud-darwin-arm64.zip",
  "release/conductor-cloud-darwin-x64.zip",
  "release/conductor-cloud-linux-arm64",
  "release/conductor-cloud-linux-x64-baseline",
  "release/conductor-cloud-npm.tgz",
  "release/checksums.sha256",
];

export function validateReleasePolicy(workflow: string, documentation: string): void {
  const root = parseMapping(workflow, "Release workflow");
  const jobs = requiredMapping(root, "jobs", "Release workflow jobs mapping");
  const prepare = requiredMapping(jobs, "prepare", "Release prepare job");
  const sign = requiredMapping(
    jobs,
    "sign-and-notarize",
    "Release sign-and-notarize job",
  );
  const publish = requiredMapping(jobs, "publish", "Release publish job");

  const prepareOutputs = requiredMapping(
    prepare,
    "outputs",
    "Release prepare job outputs",
  );
  requireStringValue(
    prepareOutputs,
    "publish",
    "$" + "{{ steps.guard.outputs.publish }}",
    "Release prepare job must expose the validated publish output.",
  );
  const branchGuardStep = requiredNamedStep(prepare, "Require the protected main branch");
  const branchGuardEnvironment = requiredMapping(
    branchGuardStep,
    "env",
    "Release prepare branch guard environment",
  );
  requireStringValue(
    branchGuardEnvironment,
    "RELEASE_REF",
    "$" + "{{ github.ref }}",
    "Release prepare branch guard must bind github.ref",
  );
  const branchGuard = requiredString(
    branchGuardStep,
    "run",
    "Release prepare branch guard",
  );
  if (
    !branchGuard.includes('if [[ "$' + '{RELEASE_REF}" != "refs/heads/main" ]]; then')
  ) {
    throw new Error("Release prepare job is missing its main-only shell guard.");
  }

  requireStringValue(
    sign,
    "if",
    PROTECTED_GUARD,
    "Release sign-and-notarize job must set if",
  );
  requireNeeds(sign, ["prepare"], "sign-and-notarize");
  requireStringValue(publish, "if", PROTECTED_GUARD, "Release publish job must set if");
  requireNeeds(publish, ["prepare", "sign-and-notarize"], "publish");

  const releaseStep = requiredNamedStep(publish, "Create GitHub release");
  const releaseEnvironment = requiredMapping(
    releaseStep,
    "env",
    "Create GitHub release environment",
  );
  requireStringValue(
    releaseEnvironment,
    "GH_REPO",
    "$" + "{{ github.repository }}",
    "Release publish job must bind gh to github.repository.",
  );
  const releaseCommand = requiredString(
    releaseStep,
    "run",
    "Create GitHub release command",
  ).trim();
  if (
    !releaseCommand.startsWith('gh release create "conductor-cloud-v$' + '{VERSION}" ')
  ) {
    throw new Error(
      "Release publish job must run the expected gh release create command.",
    );
  }
  for (const argument of [
    '--target "$' + '{GITHUB_SHA}"',
    '--title "conductor-cloud $' + '{VERSION}"',
    "--generate-notes",
  ]) {
    if (!releaseCommand.includes(argument)) {
      throw new Error(`Release publish command must include ${argument}.`);
    }
  }
  const artifactArguments = releaseCommand.match(/\brelease\/[A-Za-z0-9.*_-]+/g) ?? [];
  if (
    artifactArguments.length !== PUBLIC_ARTIFACTS.length ||
    artifactArguments.some((artifact, index) => artifact !== PUBLIC_ARTIFACTS[index])
  ) {
    throw new Error(
      `Release publish job must upload exactly: ${PUBLIC_ARTIFACTS.join(", ")}.`,
    );
  }

  if (!/restrict deployment branches to\s+`main` only/.test(documentation)) {
    throw new Error("Release documentation must require a main-only environment policy.");
  }
}

function parseMapping(source: string, label: string): Mapping {
  let parsed: unknown;
  try {
    parsed = parse(source);
  } catch (error) {
    throw new Error(`${label} is invalid YAML.`, { cause: error });
  }
  return asMapping(parsed, `${label} must contain a jobs mapping.`);
}

function requiredMapping(parent: Mapping, key: string, label: string): Mapping {
  return asMapping(parent[key], `${label} is missing.`);
}

function asMapping(value: unknown, message: string): Mapping {
  if (!isMapping(value)) {
    throw new Error(message);
  }
  return value;
}

function isMapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(parent: Mapping, key: string, label: string): string {
  const value = parent[key];
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string.`);
  }
  return value;
}

function requireStringValue(
  parent: Mapping,
  key: string,
  expected: string,
  message: string,
): void {
  if (parent[key] !== expected) {
    throw new Error(`${message}: ${expected}`);
  }
}

function requireNeeds(job: Mapping, expected: readonly string[], jobName: string): void {
  const value = job.needs;
  const actual = typeof value === "string" ? [value] : value;
  if (
    !Array.isArray(actual) ||
    !actual.every((dependency): dependency is string => typeof dependency === "string")
  ) {
    throw new Error(`Release ${jobName} job must depend on ${expected.join(", ")}.`);
  }
  const actualSet = new Set(actual);
  if (
    actual.length !== expected.length ||
    actualSet.size !== actual.length ||
    expected.some((dependency) => !actualSet.has(dependency))
  ) {
    throw new Error(`Release ${jobName} job must depend on ${expected.join(", ")}.`);
  }
}

function requiredNamedStep(job: Mapping, name: string): Mapping {
  const steps = job.steps;
  if (!Array.isArray(steps)) {
    throw new Error(`Release job containing ${name} must define steps.`);
  }
  const matches = steps.filter(
    (step): step is Mapping => isMapping(step) && step.name === name,
  );
  if (matches.length !== 1) {
    throw new Error(`Release workflow must define exactly one ${name} step.`);
  }
  return matches[0];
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
