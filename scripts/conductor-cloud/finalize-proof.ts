import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { writeJson } from "./lib.ts";
import { LIVE_ACCEPTANCE_STEP_NAMES } from "./live-acceptance.ts";

type JsonRecord = Record<string, unknown>;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      proofs: { type: "string" },
      verdict: { type: "string", required: true },
      review: { type: "string", multiple: true },
      coderabbit: { type: "string" },
      live: { type: "string" },
      blocking: { type: "string", multiple: true },
    },
    strict: true,
  });
  const proofs = values.proofs;
  if (proofs === undefined || proofs.trim().length === 0) {
    throw new Error("--proofs <path> is required.");
  }
  const proofDirectory = resolve(proofs);
  const verdict = values.verdict;
  if (verdict !== "ship" && verdict !== "hold") {
    throw new Error("--verdict must be ship or hold.");
  }
  const provenance = await readObject(join(proofDirectory, "provenance.json"));
  const shipcheck = await readObject(join(proofDirectory, "shipcheck.json"));
  const coverage = await readOptionalObject(
    join(proofDirectory, "openapi-coverage.json"),
  );
  const commit = requiredString(provenance, "commit", "provenance");
  if (requiredString(shipcheck, "commit", "shipcheck") !== commit) {
    throw new Error("Shipcheck and provenance commits differ.");
  }

  const reviewPaths = values.review ?? [];
  const reviews = (
    await Promise.all(reviewPaths.map((path) => readObject(resolve(path))))
  ).map(sanitizeReview);
  const live =
    values.live === undefined
      ? undefined
      : sanitizeLiveAcceptance(await readObject(resolve(values.live)));
  const codeRabbit =
    values.coderabbit === undefined
      ? undefined
      : sanitizeCodeRabbit(await readObject(resolve(values.coderabbit)));
  const blockingFindingIds = normalizeBlockingFindingIds(values.blocking ?? []);

  validateEvidenceCommits(commit, coverage, reviews, live, codeRabbit);

  if (verdict === "ship") {
    requirePass(shipcheck, "shipcheck");
    if (coverage === undefined) {
      throw new Error("A ship verdict requires OpenAPI coverage evidence.");
    }
    requirePass(coverage, "OpenAPI coverage");
    if (reviews.length !== 3) {
      throw new Error("A ship verdict requires exactly three independent review files.");
    }
    const expectedLenses = new Set([
      "correctness-security",
      "maintainability-code-judo",
      "cli-semantics",
    ]);
    const seenLenses = new Set<string>();
    for (const [index, review] of reviews.entries()) {
      const lens = requiredString(review, "lens", `review ${index + 1}`);
      if (!expectedLenses.has(lens) || seenLenses.has(lens)) {
        throw new Error(`Review ${index + 1} has an unexpected or duplicate lens.`);
      }
      seenLenses.add(lens);
      const findings = review.findings;
      if (!Array.isArray(findings)) {
        throw new Error(`Review ${index + 1} is missing a findings array.`);
      }
      const unresolved = findings.filter(
        (finding) =>
          !isRecord(finding) ||
          (finding.status !== "resolved" && finding.status !== "not-reproduced"),
      );
      if (unresolved.length > 0) {
        throw new Error(`Review ${index + 1} still has unresolved findings.`);
      }
    }
    if (seenLenses.size !== expectedLenses.size) {
      throw new Error("The independent review lens set is incomplete.");
    }
    if (live === undefined) {
      throw new Error("A ship verdict requires live acceptance evidence.");
    }
    requirePass(live, "live acceptance");
    validateLiveAcceptanceForShip(live);
    verifyExecutableHash(
      provenance,
      requiredString(live, "binarySha256", "live acceptance"),
    );
    if (codeRabbit === undefined) {
      throw new Error("A ship verdict requires CodeRabbit review evidence.");
    }
    validateCodeRabbitForShip(codeRabbit, commit);
    if (blockingFindingIds.length > 0) {
      throw new Error("A ship verdict cannot contain blocking finding IDs.");
    }
  } else if (blockingFindingIds.length === 0) {
    throw new Error("A hold verdict requires at least one blocking finding ID.");
  }

  await writeJson(join(proofDirectory, "reviews.json"), {
    commit,
    reviewerCount: reviews.length,
    reviews,
  });
  if (live !== undefined) {
    await writeJson(join(proofDirectory, "live-acceptance.json"), live);
  }
  if (codeRabbit !== undefined) {
    await writeJson(join(proofDirectory, "coderabbit-review.json"), codeRabbit);
  }
  await writeJson(join(proofDirectory, "verdict.json"), {
    verdict,
    blockingFindingIds,
  });
  console.log(`Quality proof finalized: ${verdict.toUpperCase()}`);
}

async function readObject(path: string): Promise<JsonRecord> {
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(value)) {
    throw new Error(`${path} must contain a JSON object.`);
  }
  return value;
}

async function readOptionalObject(path: string): Promise<JsonRecord | undefined> {
  try {
    return await readObject(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

export function sanitizeReview(review: JsonRecord, index: number): JsonRecord {
  assertExactKeys(review, ["commit", "lens", "findings"], `review ${index + 1}`);
  const findings = review.findings;
  if (!Array.isArray(findings)) {
    throw new Error(`review ${index + 1} is missing a findings array.`);
  }
  return {
    commit: requiredString(review, "commit", `review ${index + 1}`),
    lens: requiredString(review, "lens", `review ${index + 1}`),
    findings: findings.map((finding, findingIndex) => {
      if (!isRecord(finding)) {
        throw new Error(`review ${index + 1} finding ${findingIndex + 1} is invalid.`);
      }
      const context = `review ${index + 1} finding ${findingIndex + 1}`;
      assertExactKeys(
        finding,
        ["id", "severity", "status", "location", "rationale"],
        context,
      );
      return {
        id: requiredString(finding, "id", context),
        severity: requiredString(finding, "severity", context),
        status: requiredString(finding, "status", context),
        location: requiredString(finding, "location", context),
        rationale: requiredString(finding, "rationale", context),
      };
    }),
  };
}

export function sanitizeLiveAcceptance(live: JsonRecord): JsonRecord {
  assertExactKeys(
    live,
    ["commit", "binarySha256", "workspaceHash", "steps", "cleanup", "verdict"],
    "live acceptance",
  );
  if (!Array.isArray(live.steps)) {
    throw new Error("live acceptance is missing its steps array.");
  }
  const steps = live.steps.map((step, index) => {
    if (!isRecord(step)) {
      throw new Error(`live acceptance step ${index + 1} is invalid.`);
    }
    const context = `live acceptance step ${index + 1}`;
    assertExactKeys(step, ["name", "status", "durationMs"], context);
    if (
      typeof step.durationMs !== "number" ||
      !Number.isFinite(step.durationMs) ||
      step.durationMs < 0
    ) {
      throw new Error(`${context} is missing durationMs.`);
    }
    return {
      name: requiredString(step, "name", context),
      status: requiredString(step, "status", context),
      durationMs: step.durationMs,
    };
  });
  return {
    commit: requiredString(live, "commit", "live acceptance"),
    binarySha256: requiredString(live, "binarySha256", "live acceptance"),
    ...(live.workspaceHash === undefined
      ? {}
      : {
          workspaceHash: requiredString(live, "workspaceHash", "live acceptance"),
        }),
    steps,
    cleanup: requiredString(live, "cleanup", "live acceptance"),
    verdict: requiredString(live, "verdict", "live acceptance"),
  };
}

export function normalizeBlockingFindingIds(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

export function validateEvidenceCommits(
  commit: string,
  coverage: JsonRecord | undefined,
  reviews: readonly JsonRecord[],
  live: JsonRecord | undefined,
  codeRabbit: JsonRecord | undefined,
): void {
  validateEvidenceCommit(commit, coverage, "OpenAPI coverage");
  for (const [index, review] of reviews.entries()) {
    validateEvidenceCommit(commit, review, `Review ${index + 1}`);
  }
  validateEvidenceCommit(commit, live, "Live acceptance");
  validateEvidenceCommit(commit, codeRabbit, "CodeRabbit review");
}

function validateEvidenceCommit(
  commit: string,
  evidence: JsonRecord | undefined,
  context: string,
): void {
  if (evidence !== undefined && requiredString(evidence, "commit", context) !== commit) {
    throw new Error(`${context} and provenance commits differ.`);
  }
}

export function sanitizeCodeRabbit(review: JsonRecord): JsonRecord {
  assertExactKeys(
    review,
    ["commit", "tool", "version", "issues", "verdict"],
    "CodeRabbit review",
  );
  if (review.tool !== "coderabbit-cli") {
    throw new Error("CodeRabbit review has an unexpected tool.");
  }
  if (!Array.isArray(review.issues)) {
    throw new Error("CodeRabbit review is missing its issues array.");
  }
  return {
    commit: requiredString(review, "commit", "CodeRabbit review"),
    tool: "coderabbit-cli",
    version: requiredString(review, "version", "CodeRabbit review"),
    issues: review.issues.map((issue, index) => {
      if (!isRecord(issue)) {
        throw new Error(`CodeRabbit issue ${index + 1} is invalid.`);
      }
      const context = `CodeRabbit issue ${index + 1}`;
      assertExactKeys(
        issue,
        ["id", "severity", "status", "location", "rationale"],
        context,
      );
      return {
        id: requiredString(issue, "id", context),
        severity: requiredString(issue, "severity", context),
        status: requiredString(issue, "status", context),
        location: requiredString(issue, "location", context),
        rationale: requiredString(issue, "rationale", context),
      };
    }),
    verdict: requiredString(review, "verdict", "CodeRabbit review"),
  };
}

export function validateLiveAcceptanceForShip(live: JsonRecord): void {
  requirePass(live, "live acceptance");
  const workspaceHash = requiredString(live, "workspaceHash", "live acceptance");
  if (!/^sha256:[a-f0-9]{64}$/.test(workspaceHash)) {
    throw new Error("Live acceptance workspaceHash must be an exact SHA-256 redaction.");
  }
  if (live.cleanup !== "archived") {
    throw new Error("Live acceptance must archive its disposable workspace.");
  }
  if (!Array.isArray(live.steps)) {
    throw new Error("Live acceptance is missing its steps array.");
  }
  const names = live.steps.map((step) => (isRecord(step) ? step.name : undefined));
  if (JSON.stringify(names) !== JSON.stringify(LIVE_ACCEPTANCE_STEP_NAMES)) {
    throw new Error("Live acceptance does not contain the exact required step set.");
  }
  if (live.steps.some((step) => !isRecord(step) || step.status !== "pass")) {
    throw new Error("Every live acceptance step must pass.");
  }
}

export function validateCodeRabbitForShip(review: JsonRecord, commit: string): void {
  if (requiredString(review, "commit", "CodeRabbit review") !== commit) {
    throw new Error("CodeRabbit review and provenance commits differ.");
  }
  requirePass(review, "CodeRabbit review");
  if (!Array.isArray(review.issues)) {
    throw new Error("CodeRabbit review is missing its issues array.");
  }
  const unresolved = review.issues.filter(
    (issue) =>
      !isRecord(issue) ||
      (issue.status !== "resolved" && issue.status !== "not-reproduced"),
  );
  if (unresolved.length > 0) {
    throw new Error("CodeRabbit review still has unresolved issues.");
  }
}

function assertExactKeys(
  value: JsonRecord,
  allowed: readonly string[],
  context: string,
): void {
  const allowedKeys = new Set(allowed);
  const unexpected = Object.keys(value).filter((key) => !allowedKeys.has(key));
  if (unexpected.length > 0) {
    throw new Error(
      `${context} contains forbidden fields: ${unexpected.sort().join(", ")}.`,
    );
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: JsonRecord, key: string, context: string): string {
  const candidate = value[key];
  if (typeof candidate !== "string" || candidate.length === 0) {
    throw new Error(`${context} is missing ${key}.`);
  }
  return candidate;
}

function requirePass(value: JsonRecord, context: string): void {
  if (value.verdict !== "pass") {
    throw new Error(`${context} did not pass.`);
  }
}

function verifyExecutableHash(provenance: JsonRecord, liveHash: string): void {
  const hashes = provenance.executableHashes;
  if (!isRecord(hashes) || !Object.values(hashes).includes(liveHash)) {
    throw new Error(
      "Live acceptance used an executable outside the shipcheck artifacts.",
    );
  }
}

if (import.meta.main) {
  await main();
}
