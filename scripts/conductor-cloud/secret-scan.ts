import { lstat, readdir, readFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { capture, repoRoot, writeJson } from "./lib.ts";

interface SecretPattern {
  readonly name: string;
  readonly expression: RegExp;
}

interface Finding {
  readonly path: string;
  readonly kind: string;
}

const secretPatterns: readonly SecretPattern[] = [
  {
    name: "conductor-api-key",
    expression: new RegExp(`sk_${"[A-Za-z0-9_-]"}{32,}`, "g"),
  },
  {
    name: "github-token",
    expression: new RegExp(`gh[pousr]_${"[A-Za-z0-9]"}{30,}`, "g"),
  },
  { name: "npm-token", expression: new RegExp(`npm_${"[A-Za-z0-9]"}{30,}`, "g") },
  { name: "aws-access-key", expression: new RegExp(`AKIA${"[A-Z0-9]"}{16}`, "g") },
  {
    name: "slack-token",
    expression: new RegExp(`xox[baprs]-${"[A-Za-z0-9-]"}{20,}`, "g"),
  },
  {
    name: "private-key",
    expression: new RegExp(`-----BE${"GIN "}(?:RSA |EC |OPENSSH )?PRIVATE KEY-----`, "g"),
  },
];

export function findSecretKinds(text: string): readonly string[] {
  const kinds: string[] = [];
  for (const pattern of secretPatterns) {
    pattern.expression.lastIndex = 0;
    if (pattern.expression.test(text)) {
      kinds.push(pattern.name);
    }
  }
  return kinds;
}

const forbiddenProofKeys = new Set([
  "apikey",
  "authorization",
  "email",
  "environment",
  "environmentvalues",
  "prompt",
  "rawbody",
  "rawprompt",
  "rawtranscript",
  "requestbody",
  "responsebody",
  "transcript",
  "useremail",
]);

function normalizeProofKey(key: string): string {
  return key.replaceAll(/[^A-Za-z0-9]/g, "").toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isRedactedProofValue(value: unknown): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  return (
    typeof value === "string" &&
    (value === "[REDACTED]" ||
      value === "<redacted>" ||
      /^sha256:[a-f0-9]{64}$/.test(value))
  );
}

export function findForbiddenProofValues(
  value: unknown,
  prefix = "$",
): readonly string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      findForbiddenProofValues(item, `${prefix}[${index}]`),
    );
  }
  if (!isRecord(value)) {
    return [];
  }

  const findings: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    const path = `${prefix}.${key}`;
    if (forbiddenProofKeys.has(normalizeProofKey(key)) && !isRedactedProofValue(child)) {
      findings.push(path);
    }
    findings.push(...findForbiddenProofValues(child, path));
  }
  return findings;
}

export function isPathInsideRoot(path: string, root: string): boolean {
  const relativePath = relative(resolve(root), resolve(path));
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${sep}`) &&
      !isAbsolute(relativePath))
  );
}

async function collectFiles(path: string): Promise<readonly string[]> {
  const metadata = await lstat(path).catch(() => undefined);
  if (!metadata) {
    return [];
  }
  if (metadata.isSymbolicLink()) {
    return [];
  }
  if (metadata.isFile()) {
    return [path];
  }
  if (!metadata.isDirectory()) {
    return [];
  }

  const children = await readdir(path, { withFileTypes: true });
  const nested = await Promise.all(
    children
      .filter((child) => child.name !== "node_modules" && child.name !== ".git")
      .map((child) => collectFiles(join(path, child.name))),
  );
  return nested.flat();
}

async function trackedFiles(): Promise<readonly string[]> {
  const output = await capture([
    "git",
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  return output
    .split("\0")
    .filter((path) => path.length > 0)
    .map((path) => join(repoRoot, path));
}

async function scanFile(path: string, proofRoot?: string): Promise<readonly Finding[]> {
  const bytes = await readFile(path);
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const displayPath = relative(repoRoot, path) || path;
  const findings: Finding[] = [];
  for (const kind of findSecretKinds(text)) {
    findings.push({ path: displayPath, kind });
  }

  if (proofRoot && isPathInsideRoot(path, proofRoot) && extname(path) === ".json") {
    try {
      const parsed: unknown = JSON.parse(text);
      for (const jsonPath of findForbiddenProofValues(parsed)) {
        findings.push({
          path: `${displayPath}:${jsonPath}`,
          kind: "sensitive-proof-field",
        });
      }
    } catch {
      findings.push({ path: displayPath, kind: "invalid-proof-json" });
    }
  }
  return findings;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      artifacts: { type: "string", multiple: true },
      output: { type: "string" },
      proofs: { type: "string" },
    },
    strict: true,
  });
  const proofRoot = values.proofs ? resolve(values.proofs) : undefined;
  const extraRoots = [
    ...(values.artifacts ?? []).map((path) => resolve(path)),
    ...(proofRoot ? [proofRoot] : []),
  ];
  const extraFiles = (await Promise.all(extraRoots.map(collectFiles))).flat();
  const files = [...new Set([...(await trackedFiles()), ...extraFiles])].sort();
  const findings = (
    await Promise.all(files.map((path) => scanFile(path, proofRoot)))
  ).flat();
  const report = {
    scannedFiles: files.length,
    findings,
    verdict: findings.length === 0 ? "pass" : "fail",
  };

  if (values.output) {
    await writeJson(values.output, report);
  }
  console.log(`Secret scan: ${report.verdict.toUpperCase()} (${files.length} files)`);
  for (const finding of findings) {
    console.error(`${finding.kind}: ${finding.path}`);
  }
  if (findings.length > 0) {
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
