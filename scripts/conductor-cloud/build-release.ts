import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { capture, repoRoot, runOrThrow, sha256File, writeJson } from "./lib.ts";

const TARGETS: readonly string[] = [
  "bun-darwin-arm64",
  "bun-darwin-x64",
  "bun-linux-arm64",
  "bun-linux-x64-baseline",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      output: {
        type: "string",
        default: join(repoRoot, "dist", "conductor-cloud-release"),
      },
    },
    strict: true,
  });
  const outputDirectory = resolve(values.output ?? join(repoRoot, "dist"));
  await assertSafeOutputDirectory(outputDirectory);
  const entrypoint = join(repoRoot, "apps", "conductor-cli", "src", "bin.ts");
  await rm(outputDirectory, { recursive: true, force: true });
  await mkdir(outputDirectory, { recursive: true });

  await compileReleaseTargets(entrypoint, outputDirectory);

  const appManifest: unknown = JSON.parse(
    await readFile(join(repoRoot, "apps", "conductor-cli", "package.json"), "utf8"),
  );
  if (!isRecord(appManifest) || typeof appManifest.version !== "string") {
    throw new Error("CLI package is missing a valid version.");
  }
  const canonicalReadme = await readFile(
    join(repoRoot, "apps", "conductor-cli", "README.md"),
    "utf8",
  );
  const npmStage = join(outputDirectory, "npm-package");
  await mkdir(npmStage, { recursive: true });
  const npmEntrypoint = join(npmStage, "conductor-cloud.js");
  await runOrThrow(
    [
      "bun",
      "build",
      entrypoint,
      "--target=bun",
      "--packages=bundle",
      "--reject-unresolved",
      `--outfile=${npmEntrypoint}`,
    ],
    { label: "build self-contained npm bundle" },
  );
  const bundledSource = await readFile(npmEntrypoint, "utf8");
  const executableSource = bundledSource.startsWith("#!")
    ? bundledSource.replace(/^#![^\n]*\n/, "")
    : bundledSource;
  await writeFile(
    npmEntrypoint,
    `#!/usr/bin/env -S bun --no-env-file --config=/dev/null\n${executableSource}`,
  );
  await chmod(npmEntrypoint, 0o755);
  await writeJson(join(npmStage, "package.json"), {
    name: "conductor-cloud",
    version: appManifest.version,
    description: "Agent-friendly CLI for the remote Conductor Cloud API",
    license: "MIT",
    type: "module",
    repository: {
      type: "git",
      url: "git+https://github.com/kingdomseed/conductor-apps.git",
      directory: "apps/conductor-cli",
    },
    homepage:
      "https://github.com/kingdomseed/conductor-apps/tree/main/apps/conductor-cli",
    bin: { "conductor-cloud": "./conductor-cloud.js" },
    files: ["conductor-cloud.js", "README.md"],
    engines: { bun: ">=1.3.0" },
  });
  await writeFile(join(npmStage, "README.md"), canonicalReadme);

  const tarball = join(outputDirectory, "conductor-cloud-npm.tgz");
  await runOrThrow(
    ["bun", "pm", "pack", "--ignore-scripts", "--destination", outputDirectory],
    { cwd: npmStage, label: "pack self-contained npm tarball" },
  );
  const packedName = (await readdir(outputDirectory)).find(
    (name) => name.startsWith("conductor-cloud-") && name.endsWith(".tgz"),
  );
  if (packedName === undefined) {
    throw new Error("bun pm pack did not create the expected tarball.");
  }
  await rename(join(outputDirectory, packedName), tarball);

  const smokeDirectory = await mkdtemp(join(tmpdir(), "conductor-cloud-npm-smoke-"));
  try {
    await writeFile(
      join(smokeDirectory, "package.json"),
      '{"name":"conductor-cloud-smoke","private":true}\n',
    );
    await runOrThrow(["bun", "add", "--ignore-scripts", tarball], {
      cwd: smokeDirectory,
      label: "install npm tarball in a clean directory",
    });
    const installedBinary = join(
      smokeDirectory,
      "node_modules",
      ".bin",
      "conductor-cloud",
    );
    await runOrThrow([installedBinary, "--version"], {
      cwd: smokeDirectory,
      label: "smoke installed npm binary version",
    });
    await runOrThrow([installedBinary, "--help"], {
      cwd: smokeDirectory,
      label: "smoke installed npm binary help",
    });
    assertPackagedReadme(
      await readFile(
        join(smokeDirectory, "node_modules", "conductor-cloud", "README.md"),
        "utf8",
      ),
      canonicalReadme,
    );
    await writeFile(
      join(smokeDirectory, ".env"),
      "CONDUCTOR_API_KEY=would-have-loaded\nCONDUCTOR_API_URL=http://127.0.0.1:1\n",
    );
    await writeFile(
      join(smokeDirectory, "bunfig.toml"),
      'preload = ["./forbidden-preload.ts"]\n',
    );
    await writeFile(
      join(smokeDirectory, "forbidden-preload.ts"),
      'await Bun.write(".bunfig-was-loaded", "loaded");\n',
    );
    const isolated = Bun.spawn([installedBinary, "--json", "whoami"], {
      cwd: smokeDirectory,
      env: {
        ...process.env,
        CONDUCTOR_API_KEY: undefined,
        CONDUCTOR_API_URL: undefined,
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      isolated.exited,
      new Response(isolated.stdout).text(),
      new Response(isolated.stderr).text(),
    ]);
    assertFreshInstallIsolation({ exitCode, stdout, stderr });
    const preloadMarker = await access(join(smokeDirectory, ".bunfig-was-loaded"))
      .then(() => true)
      .catch(() => false);
    if (preloadMarker) {
      throw new Error("The npm binary loaded cwd bunfig.toml.");
    }
  } finally {
    await rm(smokeDirectory, { recursive: true, force: true });
  }

  const artifactNames = (await readdir(outputDirectory))
    .filter((name) => name.startsWith("conductor-cloud-") && name !== "checksums.sha256")
    .sort();
  const artifacts = await Promise.all(
    artifactNames.map(async (name) => {
      const path = join(outputDirectory, name);
      return {
        name,
        bytes: (await stat(path)).size,
        sha256: await sha256File(path),
      };
    }),
  );
  const commit = (await capture(["git", "rev-parse", "HEAD"])).trim();
  const bunVersion = (await capture(["bun", "--version"])).trim();
  await Bun.write(
    join(outputDirectory, "checksums.sha256"),
    `${artifacts.map((artifact) => `${artifact.sha256}  ${artifact.name}`).join("\n")}\n`,
  );
  await writeJson(join(outputDirectory, "manifest.json"), {
    commit,
    bunVersion,
    unsigned: true,
    artifacts,
  });
  console.log(`Prepared ${artifacts.length} unsigned artifacts in ${outputDirectory}`);
}

export function assertFreshInstallIsolation(result: {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}): void {
  let envelope: unknown;
  try {
    envelope = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error("Fresh-install isolation smoke emitted invalid JSON.", {
      cause: error,
    });
  }
  if (
    result.exitCode !== 10 ||
    result.stderr !== "" ||
    !isRecord(envelope) ||
    envelope.ok !== false ||
    !isRecord(envelope.error) ||
    envelope.error.kind !== "configuration" ||
    envelope.error.code !== "missing_conductor_api_key"
  ) {
    throw new Error("Fresh-install isolation smoke did not prove dotenv isolation.");
  }
}

export function assertPackagedReadme(packaged: string, canonical: string): void {
  if (packaged !== canonical) {
    throw new Error("The npm package README does not match the canonical CLI README.");
  }
  for (const marker of [
    "bun add --global conductor-cloud",
    "CONDUCTOR_API_KEY",
    "conductor-cloud projects list",
    "## Exit codes",
  ]) {
    if (!packaged.includes(marker)) {
      throw new Error(`The npm package README is missing required usage: ${marker}`);
    }
  }
}

export async function assertSafeOutputDirectory(outputDirectory: string): Promise<void> {
  const canonicalRepository = await realpath(repoRoot);
  const expectedReleaseRoot = join(canonicalRepository, "dist");
  const canonicalReleaseRoot = await canonicalPath(resolve(repoRoot, "dist"));
  const canonicalOutput = await canonicalPath(resolve(outputDirectory));
  const relativeOutput = relative(canonicalReleaseRoot, canonicalOutput);
  if (
    canonicalReleaseRoot !== expectedReleaseRoot ||
    relativeOutput === "" ||
    relativeOutput === ".." ||
    relativeOutput.startsWith(`..${sep}`) ||
    isAbsolute(relativeOutput)
  ) {
    throw new Error(
      "Release output must be a dedicated directory inside repository dist/.",
    );
  }
}

async function canonicalPath(path: string): Promise<string> {
  const missingSegments: string[] = [];
  let existingAncestor = resolve(path);
  while (true) {
    try {
      const canonicalAncestor = await realpath(existingAncestor);
      return resolve(canonicalAncestor, ...missingSegments.reverse());
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw error;
      }
      const parent = dirname(existingAncestor);
      if (parent === existingAncestor) {
        throw error;
      }
      missingSegments.push(existingAncestor.slice(parent.length + 1));
      existingAncestor = parent;
    }
  }
}

function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function compileReleaseTargets(
  entrypoint: string,
  outputDirectory: string,
): Promise<void> {
  const existingTemporaryFiles = new Set(
    (await readdir(repoRoot)).filter(isBunBuildTemporary),
  );
  try {
    for (const target of TARGETS) {
      const output = join(
        outputDirectory,
        `conductor-cloud-${target.replace("bun-", "")}`,
      );
      await runOrThrow(
        [
          "bun",
          "build",
          entrypoint,
          "--compile",
          `--target=${target}`,
          "--no-compile-autoload-dotenv",
          "--no-compile-autoload-bunfig",
          "--no-compile-autoload-package-json",
          `--outfile=${output}`,
        ],
        { label: `compile ${target}` },
      );
    }
  } finally {
    const generatedTemporaryFiles = (await readdir(repoRoot)).filter(
      (name) => isBunBuildTemporary(name) && !existingTemporaryFiles.has(name),
    );
    await Promise.all(
      generatedTemporaryFiles.map((name) => rm(join(repoRoot, name), { force: true })),
    );
  }
}

function isBunBuildTemporary(name: string): boolean {
  return /^\.[a-f0-9]+-[a-f0-9]+\.bun-build$/.test(name);
}

if (import.meta.main) {
  await main();
}
