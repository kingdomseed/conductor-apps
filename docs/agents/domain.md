# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Layout

This is a single-context repo.

Use:

- `CONTEXT.md` at the repo root for shared domain language, when it exists.
- `docs/adr/` for architectural decisions, when it exists.

If these files do not exist, proceed silently. Do not flag their absence or suggest creating them upfront. The `/domain-modeling` skill, reached through flows such as `/grill-with-docs` and `/improve-codebase-architecture`, can create or update domain docs when real terms or decisions are resolved.

## Use The Glossary's Vocabulary

When output names a domain concept in an issue title, refactor proposal, hypothesis, test name, or implementation note, use the term as defined in `CONTEXT.md`.

If the concept is not in the glossary yet, either avoid inventing language or note the gap for `/domain-modeling`.

## Flag ADR Conflicts

If output contradicts an existing ADR, surface the conflict explicitly instead of silently overriding it.

