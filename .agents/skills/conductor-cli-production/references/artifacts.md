# Proof Artifacts

Write proofs under:

```text
.context/conductor-cloud-quality/<utc-timestamp>-<commit>/
```

The directory is ignored working evidence, not source or release content. Store:

- `provenance.json`: commit, merge base, dirty flag, Bun version, platform, process-skill
  revision, and executable hashes;
- `openapi-coverage.json`: source URL, fetch time, document SHA-256, operation inventory,
  and mismatches;
- `shipcheck.json`: ordered leg names, status, duration, and final verdict;
- `runtime-matrix.json`: compiled artifact hash, exercised command/API counts, runtime
  sections, and named failure classes;
- `reviews.json`: stable finding IDs, reviewer lens, severity, status, and concise rationale;
- `coderabbit-review.json`: commit, tool/version, final verdict, and sanitized issue IDs,
  severities, statuses, locations, and rationales from the manual authenticated gate;
- `live-acceptance.json`: sanitized operation statuses and durations;
- `verdict.json`: exactly `ship` or `hold` with blocking finding IDs.

Do not capture general stdout or stderr. Before accepting the evidence, run the secret
scanner over tracked files, distribution artifacts, binaries, and this proof directory.
Never persist a CodeRabbit API key, prompt, raw review stream, or authentication state.

Mechanical reruns preserve agent decisions only by stable finding ID. A code fix is not
marked resolved manually: the next scan removes it. Any accepted finding needs a specific
evidence-backed rationale; bulk or duplicate rationales do not satisfy the gate.

After the three independent reviews and live acceptance, assemble the same-commit proof
with the non-secret finalizer:

```text
bun run scripts/conductor-cloud/finalize-proof.ts \
  --proofs .context/conductor-cloud-quality/<run> \
  --review <correctness.json> --review <maintainability.json> --review <cli.json> \
  --coderabbit <coderabbit-review.json> \
  --live <live-acceptance.json> --verdict ship
```

The finalizer requires a passing shipcheck and OpenAPI report, exactly three resolved
review files, a passing CodeRabbit review with no unresolved issues, a passing live report
for the same commit, and a live binary hash present in provenance. A `hold` verdict instead
requires one or more `--blocking <finding-id>` values.
It writes only `reviews.json`, `live-acceptance.json`, and the exact final
`{ verdict, blockingFindingIds }` decision; it does not capture reviewer prose streams.

Each sanitized review input uses this compact shape:

```json
{"commit":"<full-sha>","lens":"correctness-security","findings":[]}
```

The three unique lens values are `correctness-security`,
`maintainability-code-judo`, and `cli-semantics`. Findings retain only stable ID,
severity, status, location, and concise rationale fields; never copy a raw review stream
into proof storage.
