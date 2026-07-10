# Contributing

## Quality bar

- TypeScript with `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`.
- No `any`, no non-null assertions, no `as` type assertions — parse with Zod at boundaries instead.
- Zod validates webhook bodies, OAuth responses, Conductor/Linear API responses, routing markers, and env config only. Domain code does not hand-walk unknown JSON.
- Exhaustive `switch` over unions and enums with a `never` default check.
- Imports stay at the top of the file; no inline or dynamic imports.
- Keep source files under ~500 lines. Do not mix ingress, orchestration, and persistence in one module.
- Public functions in `db/`, `domain/`, `outbox/`, `routing/`, and `prompt/` need unit tests. End-to-end scenarios use local HTTP doubles.

## Verify before you push

```sh
bun run typecheck
bun test
bun run lint
```

All three must be green.
