---
name: conductor-cli-production
description: Build, verify, review, and prepare releases of the remote-only conductor-cloud CLI. Use for command-contract changes, shipcheck, live API acceptance, release readiness, or CLI quality proofs.
---

# Conductor Cloud CLI Production

Apply this workflow to changes that affect `conductor-cloud` or its shared remote API
client. It adapts Printing Press's evidence-first process to this TypeScript repository;
it does not import Printing Press's Go generator, state machine, scorecard, or product
doctrine.

## Hard boundary

`conductor-cloud` controls the hosted `api.conductor.build` service. It must not inspect,
invoke, configure, discover, or fall back to the local Conductor application or a local
Conductor CLI. Tests and documentation must preserve this distinction.

The live OpenAPI document is the coverage authority. Do not commit a pinned copy. Record
its SHA-256 only in ignored quality proofs.

## Workflow

1. **Establish the contract.** Read
   [command-contract.md](references/command-contract.md). Inventory the live API and map
   every operation to the typed client registry and at least one leaf command or an
   explicit framework-only use.
2. **Implement behind boundaries.** Parse CLI, environment, files, and HTTP responses at
   their boundaries. Keep handlers thin and keep request construction in the canonical
   client layer. Apply `principle-type-system-discipline`,
   `principle-boundary-discipline`, and `typescript-best-practices`.
3. **Run the offline gate.** Follow [shipcheck.md](references/shipcheck.md). Shipcheck is
   diagnostic: it must not format files, update goldens, or alter tracked state.
4. **Simplify isomorphically.** After characterization coverage is green, invoke
   `simplify-code-isomorphically` on the CLI and touched client code. Preserve every
   public command, output, error, timing, retry, and side-effect contract.
5. **Review independently.** Follow
   [review-orchestration.md](references/review-orchestration.md). Correctness/security,
   maintainability, and CLI semantics are separate review lenses.
6. **Run the authenticated CodeRabbit gate.** After the independent reviews, run the
   long-running CodeRabbit CLI review described in
   [review-orchestration.md](references/review-orchestration.md). This is an explicit,
   manual review gate; it is not part of offline shipcheck or CI.
7. **Prove fixes.** Invoke `verify-this` for each behavioral claim. Use the same baseline
   and treatment surface and return its explicit verdict.
8. **Run live acceptance.** Only after the offline gate is clean, and only with an
   explicitly provided hosted API key, follow [live-acceptance.md](references/live-acceptance.md).
9. **Decide.** Store sanitized evidence as described in
   [artifacts.md](references/artifacts.md). The only final verdicts are `ship` and `hold`.
   Any unresolved correctness/security finding or presumptive maintainability blocker
   means `hold`.

Allow at most two complete review/fix rounds. Never publish, sign, notarize, create a
release, update Homebrew, or run a live mutating acceptance flow without the authority
specified for that action.

## Mechanical evidence and agent judgment

Machines own inventories, test results, hashes, exit statuses, and API coverage. Agents
own semantic review and per-finding decisions. When judgment spans multiple rounds, use
a persistent ignored ledger with stable finding IDs, status, and an evidence-specific
rationale. Fixed findings disappear on the next mechanical scan; accepted findings must
remain visible.

See [skill-provenance.md](references/skill-provenance.md) for the audited upstream skills
and exact source revision used by this process.
