import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conductorOperations } from "../../packages/conductor-client/src/index.ts";
import { verifyErrorEnvelope } from "./compiled-invocation.ts";
import { startFakeApi } from "./fake-api.ts";
import {
  normalizeBlockingFindingIds,
  sanitizeCodeRabbit,
  sanitizeLiveAcceptance,
  sanitizeReview,
  validateCodeRabbitForShip,
  validateEvidenceCommits,
  validateLiveAcceptanceForShip,
} from "./finalize-proof.ts";
import { repoRoot, writeJson } from "./lib.ts";
import {
  credentialFreeRepositoryUrl,
  firstTranscriptMessageId,
  LIVE_ACCEPTANCE_STEP_NAMES,
  liveChildEnvironment,
  liveCleanupOutcome,
  recoveryWorkspaceId,
} from "./live-acceptance.ts";
import { createCoverageReport } from "./openapi-coverage.ts";
import { validateReleasePolicy } from "./release-policy.ts";
import {
  findForbiddenProofValues,
  findSecretKinds,
  isPathInsideRoot,
  isRedactedProofValue,
} from "./secret-scan.ts";

let stopFake: (() => void) | undefined;

afterEach(() => {
  stopFake?.();
  stopFake = undefined;
});

describe("Conductor Cloud quality guards", () => {
  test("fake SQL accepts only bounded transcript-view reads", async () => {
    const fake = startFakeApi();
    stopFake = fake.stop;
    expect(await queryStatus(fake.baseUrl, "SELECT * FROM messages LIMIT 1")).toBe(400);
    expect(
      await queryStatus(
        fake.baseUrl,
        "SELECT session_id FROM session_transcripts_view LIMIT 1",
      ),
    ).toBe(200);
    expect(
      await queryStatus(fake.baseUrl, "SELECT * FROM session_transcripts_view"),
    ).toBe(400);
  });

  test("proof sanitizers reject prompt, email, and body fields", () => {
    expect(() =>
      sanitizeReview(
        {
          commit: "commit",
          lens: "correctness-security",
          findings: [],
          prompt: "raw prompt",
        },
        0,
      ),
    ).toThrow("forbidden fields: prompt");
    expect(() =>
      sanitizeLiveAcceptance({
        commit: "commit",
        binarySha256: "hash",
        workspaceHash: "sha256:workspace",
        steps: [],
        cleanup: "archived",
        verdict: "pass",
        email: "person@example.invalid",
        rawBody: { secret: true },
      }),
    ).toThrow("email, rawBody");
  });

  test("secret scanning recognizes the full Conductor key alphabet", () => {
    expect(findSecretKinds(`sk_${"a".repeat(32)}`)).toContain("conductor-api-key");
    expect(findSecretKinds(`sk_${"a".repeat(15)}-${"b".repeat(15)}_`)).toContain(
      "conductor-api-key",
    );
    expect(findSecretKinds(`sk_${"A_b-".repeat(10)}`)).toContain("conductor-api-key");
    expect(findSecretKinds("sk_not_safe")).not.toContain("conductor-api-key");
    expect(findSecretKinds(`sk_${"a".repeat(16)}.${"b".repeat(16)}`)).not.toContain(
      "conductor-api-key",
    );
  });

  test("proof finalizer rejects empty blockers and invalid evidence metadata", () => {
    expect(normalizeBlockingFindingIds(["", "   ", " finding-1 ", "finding-1"])).toEqual([
      "finding-1",
    ]);
    expect(() =>
      sanitizeLiveAcceptance({
        ...completeLiveAcceptance(),
        steps: [{ name: "identity", status: "pass", durationMs: -1 }],
      }),
    ).toThrow("missing durationMs");
    expect(() =>
      validateEvidenceCommits(
        "commit",
        { commit: "other" },
        [{ commit: "commit" }],
        { commit: "commit" },
        { commit: "commit" },
      ),
    ).toThrow("OpenAPI coverage and provenance commits differ");
    expect(() =>
      validateEvidenceCommits(
        "commit",
        { commit: "commit" },
        [{ commit: "other" }],
        { commit: "commit" },
        { commit: "commit" },
      ),
    ).toThrow("Review 1 and provenance commits differ");
  });

  test("generated OpenAPI coverage binds to the finalizer commit", () => {
    const paths: Record<string, Record<string, { operationId: string }>> = {};
    for (const operation of Object.values(conductorOperations)) {
      const path = paths[operation.pathTemplate] ?? {};
      path[operation.method.toLowerCase()] = { operationId: operation.operationId };
      paths[operation.pathTemplate] = path;
    }
    const report = createCoverageReport(
      new TextEncoder().encode(JSON.stringify({ openapi: "3.0.3", paths })),
      "https://example.invalid/openapi.json",
      "commit",
    );

    expect(report.commit).toBe("commit");
    expect(report.verdict).toBe("pass");
    expect(() =>
      validateEvidenceCommits("commit", report, [], undefined, undefined),
    ).not.toThrow();
  });

  test("OpenAPI shipcheck rejects an empty operation ID", () => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        openapi: "3.0.3",
        paths: { "/v0/projects": { get: { operationId: "" } } },
      }),
    );

    expect(() =>
      createCoverageReport(bytes, "https://example.invalid/openapi.json", "commit"),
    ).toThrow("operation GET /v0/projects has no operationId");
  });

  test("OpenAPI shipcheck reports method and path drift", () => {
    const paths: Record<string, Record<string, { operationId: string }>> = {};
    for (const operation of Object.values(conductorOperations)) {
      const path =
        operation.operationId === "projects.list"
          ? "/v0/renamed-projects"
          : operation.pathTemplate;
      const method =
        operation.operationId === "projects.list"
          ? "post"
          : operation.method.toLowerCase();
      const pathItem = paths[path] ?? {};
      pathItem[method] = { operationId: operation.operationId };
      paths[path] = pathItem;
    }

    const report = createCoverageReport(
      new TextEncoder().encode(JSON.stringify({ openapi: "3.0.3", paths })),
      "https://example.invalid/openapi.json",
      "commit",
    );

    expect(report.verdict).toBe("fail");
    expect(report.mismatches).toContainEqual({
      kind: "contract-mismatch",
      operationId: "projects.list",
      expected: "GET /v0/projects",
      actual: "POST /v0/renamed-projects",
    });
  });

  test("finalizer reports a missing --proofs argument before filesystem access", async () => {
    const child = Bun.spawn(
      [
        "bun",
        "run",
        join(repoRoot, "scripts", "conductor-cloud", "finalize-proof.ts"),
        "--verdict",
        "hold",
        "--blocking",
        "missing-proofs",
      ],
      { cwd: repoRoot, stdout: "pipe", stderr: "pipe" },
    );
    const [exitCode, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
      new Response(child.stdout).text(),
    ]);
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("--proofs <path> is required.");
    expect(stderr).not.toContain("ENOENT");
  });

  test("release policy rejects a workflow without a main guard", () => {
    expect(() => validateReleasePolicy("workflow_dispatch: {}", "main only")).toThrow(
      "jobs mapping",
    );
  });

  test("live acceptance reads messages by transcript event ID", () => {
    expect(
      firstTranscriptMessageId({
        receipt: { messageId: "caller-correlation-id" },
        finalAnswer: {
          messages: [
            {
              id: "transcript-event-id",
              type: "userMessage",
              content: { id: "caller-correlation-id", message: "redacted" },
            },
          ],
        },
      }),
    ).toBe("transcript-event-id");
  });

  test("compiled failure envelopes require a non-null object error", () => {
    expect(() =>
      verifyErrorEnvelope(JSON.stringify({ ok: false, error: null }), "null error"),
    ).toThrow("did not emit one failure envelope");
    expect(() =>
      verifyErrorEnvelope(JSON.stringify({ ok: false, error: [] }), "array error"),
    ).toThrow("did not emit one failure envelope");
    expect(() =>
      verifyErrorEnvelope(
        JSON.stringify({ ok: false, error: { kind: "api" } }),
        "object error",
      ),
    ).not.toThrow();
  });

  test("CI installs the frozen graph before loading shipcheck", async () => {
    const workflow = await readFile(
      new URL("../../.github/workflows/conductor-cloud-ci.yml", import.meta.url),
      "utf8",
    );
    const install = workflow.indexOf("bun install --frozen-lockfile");
    const shipcheck = workflow.indexOf("bun run cli:shipcheck");
    expect(install).toBeGreaterThan(-1);
    expect(shipcheck).toBeGreaterThan(-1);
    expect(install).toBeLessThan(shipcheck);
  });

  test("shipcheck defers dependency-bearing imports until after frozen install", async () => {
    const source = await readFile(
      join(repoRoot, "scripts", "conductor-cloud", "shipcheck.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/^import .*\.\.\/\.\.\/(?:apps|packages)\//m);
    const install = source.indexOf('await step("frozen-toolchain-and-audit"');
    const cliImport = source.indexOf(
      'import("../../apps/conductor-cli/src/registry.ts")',
    );
    const clientImport = source.indexOf(
      'import("../../packages/conductor-client/src/index.ts")',
    );
    expect(install).toBeGreaterThan(-1);
    expect(cliImport).toBeGreaterThan(install);
    expect(clientImport).toBeGreaterThan(install);
  });

  test("secret proof fields are normalized and hashes are exact", () => {
    expect(findForbiddenProofValues({ "RAW-Prompt": "secret" })).toEqual([
      "$.RAW-Prompt",
    ]);
    expect(findForbiddenProofValues({ API_KEY: "secret" })).toEqual(["$.API_KEY"]);
    expect(isRedactedProofValue(`sha256:${"a".repeat(64)}`)).toBe(true);
    expect(isRedactedProofValue("sha256:not-a-hash")).toBe(false);
    expect(isRedactedProofValue(`sha256:${"g".repeat(64)}`)).toBe(false);
  });

  test("proof containment rejects sibling prefix collisions", () => {
    const proofRoot = join(repoRoot, ".context", "proofs");
    expect(isPathInsideRoot(join(proofRoot, "review.json"), proofRoot)).toBe(true);
    expect(isPathInsideRoot(proofRoot, proofRoot)).toBe(true);
    expect(
      isPathInsideRoot(
        join(repoRoot, ".context", "proofs-sibling", "review.json"),
        proofRoot,
      ),
    ).toBe(false);
  });

  test("live acceptance passes only Conductor credentials to child processes", () => {
    expect(
      liveChildEnvironment({
        CONDUCTOR_API_KEY: "key",
        CONDUCTOR_API_URL: "https://api.conductor.build",
        CONDUCTOR_SESSION_ID: "session",
        NPM_TOKEN: "must-not-leak",
        AWS_SECRET_ACCESS_KEY: "must-not-leak",
      }),
    ).toEqual({
      CONDUCTOR_API_KEY: "key",
      CONDUCTOR_API_URL: "https://api.conductor.build",
      CONDUCTOR_SESSION_ID: "session",
    });
  });

  test("live acceptance normalizes Git SSH URLs and rejects credential-bearing URLs", () => {
    expect(credentialFreeRepositoryUrl("git@github.com:owner/repo.git")).toBe(
      "https://github.com/owner/repo.git",
    );
    expect(credentialFreeRepositoryUrl("ssh://git@github.com/owner/repo.git")).toBe(
      "https://github.com/owner/repo.git",
    );
    expect(() =>
      credentialFreeRepositoryUrl("https://token@github.com/owner/repo.git"),
    ).toThrow("credential-free");
    expect(() =>
      credentialFreeRepositoryUrl("https://github.com/owner/repo.git?token=secret"),
    ).toThrow("credentials or parameters");
  });

  test("ambiguous workspace creation can recover cleanup ownership", () => {
    const response = {
      data: [
        { id: "other", name: "other-workspace" },
        { id: "recovered", name: "unique-acceptance-name" },
      ],
    };
    expect(recoveryWorkspaceId(response, "unique-acceptance-name")).toBe("recovered");
    expect(
      liveCleanupOutcome({
        cleanupFailed: false,
        workspaceId: "recovered",
        workspaceCreationAmbiguous: true,
      }),
    ).toBe("archived");
    expect(
      liveCleanupOutcome({
        cleanupFailed: false,
        workspaceId: undefined,
        workspaceCreationAmbiguous: true,
      }),
    ).toBe("unknown");
    expect(() =>
      recoveryWorkspaceId(
        {
          data: [
            { id: "one", name: "same" },
            { id: "two", name: "same" },
          ],
        },
        "same",
      ),
    ).toThrow("multiple workspaces");
  });

  test("live acceptance finalization requires complete passing archived evidence", () => {
    const live = completeLiveAcceptance();
    expect(() => validateLiveAcceptanceForShip(live)).not.toThrow();
    expect(() =>
      validateLiveAcceptanceForShip({ ...live, steps: live.steps.slice(1) }),
    ).toThrow("exact required step set");
    expect(() =>
      validateLiveAcceptanceForShip({
        ...live,
        steps: live.steps.map((step, index) =>
          index === 0 ? { ...step, status: "fail" } : step,
        ),
      }),
    ).toThrow("Every live acceptance step must pass");
    expect(() =>
      validateLiveAcceptanceForShip({ ...live, cleanup: "not-created" }),
    ).toThrow("must archive");
    expect(() =>
      validateLiveAcceptanceForShip({ ...live, workspaceHash: "sha256:short" }),
    ).toThrow("exact SHA-256");
    expect(() => validateLiveAcceptanceForShip({ ...live, verdict: "fail" })).toThrow(
      "did not pass",
    );
  });

  test("CodeRabbit evidence is exact, passing, and resolved", () => {
    const review = sanitizeCodeRabbit(completeCodeRabbitReview("resolved"));
    expect(() => validateCodeRabbitForShip(review, "commit")).not.toThrow();
    const unresolved = sanitizeCodeRabbit(completeCodeRabbitReview("open"));
    expect(() => validateCodeRabbitForShip(unresolved, "commit")).toThrow(
      "unresolved issues",
    );
    expect(() =>
      sanitizeCodeRabbit({ ...completeCodeRabbitReview("resolved"), rawBody: "secret" }),
    ).toThrow("forbidden fields: rawBody");
    expect(findForbiddenProofValues(review)).toEqual([]);
  });

  test("writeJson restricts both new and existing proof files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "conductor-cloud-proof-"));
    const path = join(directory, "proof.json");
    try {
      await writeFile(path, "{}\n", { mode: 0o666 });
      await chmod(path, 0o644);
      await writeJson(path, { verdict: "pass" });
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("signing credentials use a private unique temporary directory", async () => {
    const script = await readFile(
      join(repoRoot, "scripts", "conductor-cloud", "sign-and-notarize-darwin.sh"),
      "utf8",
    );
    expect(script).toContain(
      'mktemp -d "$' +
        "{RUNNER_TEMP:-$" +
        '{TMPDIR:-/tmp}}/conductor-cloud-signing.XXXXXX"',
    );
    expect(script).toContain('chmod 700 "$' + '{signing_temp_directory}"');
    expect(script).toContain(
      '/usr/bin/install -m 0755 "$' + '{source_path}" "$' + '{signed_path}"',
    );
    expect(script).toContain('rm -f "$' + '{signed_path}"');
    expect(script).toContain('rm -rf "$' + '{signing_temp_directory}"');
  });

  test("shipcheck separates executable hashes from package artifact hashes", async () => {
    const source = await readFile(
      join(repoRoot, "scripts", "conductor-cloud", "shipcheck.ts"),
      "utf8",
    );
    const executableSection = source.slice(
      source.indexOf("executableHashes:"),
      source.indexOf("artifactHashes:"),
    );
    const artifactSection = source.slice(
      source.indexOf("artifactHashes:"),
      source.indexOf("compiled-version-and-recursive-help"),
    );
    expect(executableSection).not.toContain("npmTarball");
    expect(artifactSection).toContain("npmTarball");
  });

  test("release policy validates protected jobs independently and binds gh repo", async () => {
    const [workflow, documentation] = await Promise.all([
      readFile(
        join(repoRoot, ".github", "workflows", "conductor-cloud-release.yml"),
        "utf8",
      ),
      readFile(join(repoRoot, "docs", "conductor-cloud", "RELEASE.md"), "utf8"),
    ]);
    expect(() => validateReleasePolicy(workflow, documentation)).not.toThrow();
    expect(() =>
      validateReleasePolicy(
        workflow.replace(
          "needs: [prepare, sign-and-notarize]",
          "needs: [sign-and-notarize, prepare]",
        ),
        documentation.replace(
          "restrict deployment branches to\n`main` only",
          "restrict deployment branches to `main` only",
        ),
      ),
    ).not.toThrow();
    expect(() =>
      validateReleasePolicy(
        workflow.replace(
          "needs: [prepare, sign-and-notarize]",
          "needs: [prepare, prepare]",
        ),
        documentation,
      ),
    ).toThrow("publish job must depend on");
    expect(() =>
      validateReleasePolicy(
        workflow.replace(
          "    if: github.ref == 'refs/heads/main' && needs.prepare.outputs.publish == 'true'",
          "    if: true",
        ),
        documentation,
      ),
    ).toThrow("sign-and-notarize job must set if");
    expect(() =>
      validateReleasePolicy(
        workflow.replace(
          "  publish:\n    if: github.ref == 'refs/heads/main' && needs.prepare.outputs.publish == 'true'",
          "  publish:\n    if: true",
        ),
        documentation,
      ),
    ).toThrow("publish job must set if");
    expect(() =>
      validateReleasePolicy(
        workflow.replace("          GH_REPO: $" + "{{ github.repository }}\n", ""),
        documentation,
      ),
    ).toThrow("bind gh to github.repository");
    expect(() =>
      validateReleasePolicy(
        workflow.replace(
          "          release/conductor-cloud-darwin-arm64.zip\n",
          "          release/*\n",
        ),
        documentation,
      ),
    ).toThrow("must upload exactly");
  });
});

function completeLiveAcceptance() {
  return {
    commit: "commit",
    binarySha256: "a".repeat(64),
    workspaceHash: `sha256:${"b".repeat(64)}`,
    steps: LIVE_ACCEPTANCE_STEP_NAMES.map((name) => ({
      name,
      status: "pass",
      durationMs: 1,
    })),
    cleanup: "archived",
    verdict: "pass",
  };
}

function completeCodeRabbitReview(status: string) {
  return {
    commit: "commit",
    tool: "coderabbit-cli",
    version: "1.2.3",
    issues: [
      {
        id: "CR-1",
        severity: "high",
        status,
        location: "script.ts:1",
        rationale: "Verified by a focused regression test.",
      },
    ],
    verdict: "pass",
  };
}

async function queryStatus(baseUrl: string, query: string): Promise<number> {
  const response = await fetch(`${baseUrl}/v0/sql`, {
    method: "POST",
    headers: {
      authorization: "Bearer fake-conductor-key",
      "content-type": "application/json",
      "x-conductor-session-id": "quality-session-id",
    },
    body: JSON.stringify({ query }),
  });
  return response.status;
}
