import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { repoRoot } from "./lib.ts";

export function validateReleasePolicy(workflow: string, documentation: string): void {
  const jobs = parseWorkflowJobs(workflow);
  const prepare = requiredJob(jobs, "prepare");
  const sign = requiredJob(jobs, "sign-and-notarize");
  const publish = requiredJob(jobs, "publish");
  const protectedGuard =
    "github.ref == 'refs/heads/main' && needs.prepare.outputs.publish == 'true'";
  const prepareBranchGuard = 'if [[ "$' + '{RELEASE_REF}" != "refs/heads/main" ]]; then';

  if (!prepare.includes(prepareBranchGuard)) {
    throw new Error("Release prepare job is missing its main-only shell guard.");
  }
  if (!prepare.includes("publish: $" + "{{ steps.guard.outputs.publish }}")) {
    throw new Error("Release prepare job must expose the validated publish output.");
  }
  requireJobProperty(sign, "if", protectedGuard, "sign-and-notarize");
  requireJobProperty(sign, "needs", "prepare", "sign-and-notarize");
  requireJobProperty(publish, "if", protectedGuard, "publish");
  requireJobProperty(publish, "needs", "[prepare, sign-and-notarize]", "publish");
  const releaseStep = requiredStep(publish, "Create GitHub release");
  if (!releaseStep.includes("GH_REPO: $" + "{{ github.repository }}")) {
    throw new Error("Release publish job must bind gh to github.repository.");
  }
  if (releaseStep.includes("release/*")) {
    throw new Error("Release publish job must not upload release/*.");
  }
  const publicArtifacts = [
    "release/conductor-cloud-darwin-arm64.zip",
    "release/conductor-cloud-darwin-x64.zip",
    "release/conductor-cloud-linux-arm64",
    "release/conductor-cloud-linux-x64-baseline",
    "release/conductor-cloud-npm.tgz",
    "release/checksums.sha256",
  ];
  for (const artifact of publicArtifacts) {
    if (!releaseStep.includes(artifact)) {
      throw new Error(`Release publish job must upload ${artifact}.`);
    }
  }
  if (!documentation.includes("restrict deployment branches to\n`main` only")) {
    throw new Error("Release documentation must require a main-only environment policy.");
  }
}

export function parseWorkflowJobs(workflow: string): ReadonlyMap<string, string> {
  const lines = workflow.split(/\r?\n/);
  const jobsLine = lines.indexOf("jobs:");
  if (jobsLine === -1) {
    throw new Error("Release workflow is missing the jobs mapping.");
  }

  const jobs = new Map<string, string[]>();
  let current: string | undefined;
  for (const line of lines.slice(jobsLine + 1)) {
    if (/^\S/.test(line)) {
      break;
    }
    const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (header) {
      const name = header[1];
      if (jobs.has(name)) {
        throw new Error(`Release workflow contains duplicate job: ${name}`);
      }
      jobs.set(name, []);
      current = name;
      continue;
    }
    if (current) {
      jobs.get(current)?.push(line);
    }
  }
  return new Map([...jobs].map(([name, body]) => [name, body.join("\n")]));
}

function requiredStep(job: string, name: string): string {
  const lines = job.split(/\r?\n/);
  const header = `      - name: ${name}`;
  const start = lines.indexOf(header);
  if (start === -1) {
    throw new Error(`Release publish job is missing the ${name} step.`);
  }
  const following = lines.slice(start + 1);
  const length = following.findIndex((line) => /^ {6}- /.test(line));
  return [lines[start], ...following.slice(0, length === -1 ? undefined : length)].join(
    "\n",
  );
}

function requiredJob(jobs: ReadonlyMap<string, string>, name: string): string {
  const job = jobs.get(name);
  if (job === undefined) {
    throw new Error(`Release workflow is missing the ${name} job.`);
  }
  return job;
}

function requireJobProperty(
  job: string,
  property: string,
  expected: string,
  jobName: string,
): void {
  const expression = new RegExp(`^    ${property}:\\s*(.+?)\\s*$`, "gm");
  const values = [...job.matchAll(expression)].map((match) => match[1]);
  if (values.length !== 1 || values[0] !== expected) {
    throw new Error(
      `Release ${jobName} job must set ${property}: ${expected} exactly once.`,
    );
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
