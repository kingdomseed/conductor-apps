# Review Orchestration

Use Max reasoning, not Ultra. Spawn three independent reviewers after the first clean
offline shipcheck and the isomorphic simplification pass:

1. `thermo-nuclear-review` for correctness, security, breakage, and developer experience;
2. `thermo-nuclear-code-quality-review` for structure, boundaries, type cleanliness, and
   code-judo simplification;
3. `cli-for-agents` for commands, help, examples, stdin, non-interactivity, idempotency,
   destructive safety, dry-run, and machine output.

Give every reviewer the same objective, `origin/main...HEAD` scope, merge-base SHA,
changed-file inventory, public contracts, and relevant full files. Reviewers inspect only
added or modified behavior but must trace its effects across callers.

Run reviews from fresh context. Correctness reviewers must finish their audit before
reading PR discussion. Reviewers report only evidence-backed findings with severity,
location, violated contract, reproduction, and smallest safe remedy.

Deduplicate by underlying cause, not wording. Require:

- zero unresolved correctness or security findings;
- zero presumptive maintainability blockers;
- no unsupported public-help or output claims.

For each behavioral fix, invoke `verify-this` with a falsifiable claim and matched
baseline/treatment evidence. Rerun the full offline shipcheck and all affected review
lenses. Permit no more than two complete refinement rounds; otherwise record `hold`.
