import { readdir } from "node:fs/promises";
import { arch, platform } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  capture,
  repoRoot,
  runOrThrow,
  sha256File,
  utcArtifactStamp,
  writeJson,
} from "./lib.ts";

const EXPECTED_BUN_VERSION = "1.3.14";

interface StepRecord {
  readonly name: string;
  readonly status: "pass" | "fail";
  readonly durationMs: number;
}

function hostReleaseBinary(releaseDirectory: string): string {
  const os = platform() === "darwin" ? "darwin" : platform() === "linux" ? "linux" : "";
  const cpu = arch() === "arm64" ? "arm64" : arch() === "x64" ? "x64" : "";
  if (!os || !cpu) {
    throw new Error(`Unsupported shipcheck host: ${platform()} ${arch()}.`);
  }
  const suffix = os === "linux" && cpu === "x64" ? "linux-x64-baseline" : `${os}-${cpu}`;
  return join(releaseDirectory, `conductor-cloud-${suffix}`);
}

async function optionalCapture(command: readonly string[]): Promise<string | undefined> {
  try {
    return (await capture(command)).trim();
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const commit = (await capture(["git", "rev-parse", "HEAD"])).trim();
  const { values } = parseArgs({
    options: {
      proofs: {
        type: "string",
        default: join(
          repoRoot,
          ".context",
          "conductor-cloud-quality",
          `${utcArtifactStamp()}-${commit.slice(0, 12)}`,
        ),
      },
    },
    strict: true,
  });
  const proofDirectory = resolve(values.proofs ?? join(repoRoot, ".context"));
  const releaseDirectory = join(repoRoot, "dist", "conductor-cloud-release");
  const bundle = join(repoRoot, "apps", "conductor-cli", "dist", "conductor-cloud.js");
  const shipcheckPath = join(proofDirectory, "shipcheck.json");
  const steps: StepRecord[] = [];
  let failedStep: string | undefined;

  const provenance = {
    commit,
    mergeBase: await optionalCapture(["git", "merge-base", "HEAD", "origin/main"]),
    dirty: (await capture(["git", "status", "--porcelain"])).trim().length > 0,
    bunVersion: (await capture(["bun", "--version"])).trim(),
    platform: `${platform()}-${arch()}`,
    cursorPluginsCommit: "a29f5a8ca161b1de4ffc5484454958bebc04eaa5",
    printingPressCommit: "cdf7f4cde83353de2d9389b5b2253e57204ebb9a",
    processSkillSha256: await sha256File(
      join(repoRoot, ".agents", "skills", "conductor-cli-production", "SKILL.md"),
    ),
  };
  await writeJson(join(proofDirectory, "provenance.json"), provenance);

  async function persist(verdict: "running" | "pass" | "fail"): Promise<void> {
    await writeJson(shipcheckPath, {
      commit,
      steps,
      failedStep,
      verdict,
    });
  }

  async function step(name: string, operation: () => Promise<void>): Promise<void> {
    const startedAt = performance.now();
    try {
      await operation();
      steps.push({
        name,
        status: "pass",
        durationMs: Math.round(performance.now() - startedAt),
      });
      await persist("running");
    } catch (error) {
      failedStep = name;
      steps.push({
        name,
        status: "fail",
        durationMs: Math.round(performance.now() - startedAt),
      });
      await persist("fail");
      throw error;
    }
  }

  await persist("running");
  await step("frozen-toolchain-and-audit", async () => {
    const bunVersion = (await capture(["bun", "--version"])).trim();
    if (bunVersion !== EXPECTED_BUN_VERSION) {
      throw new Error(`Expected Bun ${EXPECTED_BUN_VERSION}; found ${bunVersion}.`);
    }
    await runOrThrow(["bun", "install", "--frozen-lockfile"]);
    await runOrThrow(["bun", "audit", "--audit-level=high"]);
  });
  const [{ commandContracts }, { conductorOperationIds }] = await Promise.all([
    import("../../apps/conductor-cli/src/registry.ts"),
    import("../../packages/conductor-client/src/index.ts"),
  ]);
  await step("typecheck-tests-and-lint", async () => {
    await runOrThrow(["bun", "run", "typecheck"]);
    await runOrThrow(["bun", "test"]);
    await runOrThrow(["bun", "run", "lint"]);
    const qualitySources = (await readdir(join(repoRoot, "scripts", "conductor-cloud")))
      .filter((name) => name.endsWith(".ts"))
      .sort()
      .map((name) => `scripts/conductor-cloud/${name}`);
    await runOrThrow([
      "bunx",
      "tsc",
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--target",
      "ESNext",
      "--module",
      "Preserve",
      "--moduleResolution",
      "Bundler",
      "--allowImportingTsExtensions",
      "--types",
      "bun",
      ...qualitySources,
    ]);
  });
  await step("build-package-and-release-candidates", async () => {
    await runOrThrow(["bun", "run", "--cwd", "apps/conductor-cli", "build"]);
    await runOrThrow([
      "bun",
      "run",
      "scripts/conductor-cloud/build-release.ts",
      "--output",
      releaseDirectory,
    ]);
    await writeJson(join(proofDirectory, "provenance.json"), {
      ...provenance,
      executableHashes: {
        bundle: await sha256File(bundle),
        darwinArm64: await sha256File(
          join(releaseDirectory, "conductor-cloud-darwin-arm64"),
        ),
        darwinX64: await sha256File(join(releaseDirectory, "conductor-cloud-darwin-x64")),
        linuxArm64: await sha256File(
          join(releaseDirectory, "conductor-cloud-linux-arm64"),
        ),
        linuxX64: await sha256File(
          join(releaseDirectory, "conductor-cloud-linux-x64-baseline"),
        ),
      },
      artifactHashes: {
        npmTarball: await sha256File(join(releaseDirectory, "conductor-cloud-npm.tgz")),
      },
    });
  });
  await step("compiled-version-and-recursive-help", async () => {
    await runOrThrow(["bun", bundle, "--version"]);
    await runOrThrow([hostReleaseBinary(releaseDirectory), "--version"]);
    for (const contract of commandContracts) {
      await runOrThrow(["bun", bundle, ...contract.path.split(" "), "--help"], {
        label: `help: ${contract.path}`,
      });
    }
  });
  await step("release-policy", async () => {
    await runOrThrow(["bun", "run", "scripts/conductor-cloud/release-policy.ts"]);
  });
  await step("live-openapi-coverage", async () => {
    await runOrThrow([
      "bun",
      "run",
      "scripts/conductor-cloud/openapi-coverage.ts",
      "--output",
      join(proofDirectory, "openapi-coverage.json"),
    ]);
  });
  await step("public-contract-and-goldens", async () => {
    await runOrThrow([
      "bun",
      "run",
      "scripts/conductor-cloud/fake-acceptance.ts",
      "--binary",
      hostReleaseBinary(releaseDirectory),
      "--section",
      "contract",
    ]);
  });
  await step("compiled-fake-api-runtime", async () => {
    await runOrThrow([
      "bun",
      "run",
      "scripts/conductor-cloud/fake-acceptance.ts",
      "--binary",
      hostReleaseBinary(releaseDirectory),
      "--section",
      "runtime",
    ]);
  });
  await step("failure-and-interruption-matrix", async () => {
    await runOrThrow([
      "bun",
      "run",
      "scripts/conductor-cloud/fake-acceptance.ts",
      "--binary",
      hostReleaseBinary(releaseDirectory),
      "--section",
      "failures",
    ]);
  });
  await step("documented-examples", async () => {
    await runOrThrow([
      "bun",
      "run",
      "scripts/conductor-cloud/fake-acceptance.ts",
      "--binary",
      hostReleaseBinary(releaseDirectory),
      "--section",
      "examples",
    ]);
  });
  await writeJson(join(proofDirectory, "runtime-matrix.json"), {
    commit,
    binarySha256: await sha256File(hostReleaseBinary(releaseDirectory)),
    platform: `${platform()}-${arch()}`,
    commandLeafCount: commandContracts.length,
    apiOperationCount: conductorOperationIds.length,
    sections: [
      "public-contract-and-goldens",
      "compiled-fake-api-runtime",
      "failure-and-interruption-matrix",
      "documented-examples",
    ].map((name) => ({ name, verdict: "pass" })),
    failureCases: [
      "401",
      "403",
      "404",
      "409",
      "429",
      "502",
      "503",
      "504",
      "slow-timeout",
      "transport",
      "malformed-json",
      "schema-drift",
      "retry-after",
      "no-mutation-retry",
      "sigint-130",
      "dry-run-redaction",
      "no-tty",
    ],
    verdict: "pass",
  });
  await writeJson(join(proofDirectory, "reviews.json"), {
    status: "pending",
    findings: [],
  });
  await writeJson(join(proofDirectory, "verdict.json"), {
    verdict: "hold",
    blockingFindingIds: ["pending-independent-reviews", "pending-live-acceptance"],
  });
  await step("secret-scan", async () => {
    await runOrThrow([
      "bun",
      "run",
      "scripts/conductor-cloud/secret-scan.ts",
      "--artifacts",
      releaseDirectory,
      "--proofs",
      proofDirectory,
      "--output",
      join(proofDirectory, "secret-scan.json"),
    ]);
  });

  await persist("pass");
  console.log(`\nConductor Cloud shipcheck: PASS\nProofs: ${proofDirectory}`);
}

await main();
