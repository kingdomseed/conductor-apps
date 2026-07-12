import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { writeJson } from "./lib.ts";

type JsonRecord = Record<string, unknown>;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      proofs: { type: "string", required: true },
      verdict: { type: "string", required: true },
      review: { type: "string", multiple: true },
      live: { type: "string" },
      blocking: { type: "string", multiple: true },
    },
    strict: true,
  });
  const proofDirectory = resolve(values.proofs ?? "");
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
  const reviews = await Promise.all(reviewPaths.map((path) => readObject(resolve(path))));
  const live =
    values.live === undefined ? undefined : await readObject(resolve(values.live));
  const blockingFindingIds = [...new Set(values.blocking ?? [])].sort();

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
      if (requiredString(review, "commit", `review ${index + 1}`) !== commit) {
        throw new Error(`Review ${index + 1} and provenance commits differ.`);
      }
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
    if (requiredString(live, "commit", "live acceptance") !== commit) {
      throw new Error("Live acceptance and provenance commits differ.");
    }
    verifyExecutableHash(
      provenance,
      requiredString(live, "binarySha256", "live acceptance"),
    );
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

await main();
