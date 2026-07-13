# Contributing

## Documentation sources

- `SPEC.md` owns Linear product direction and planned behavior.
- `apps/linear-agent/README.md` owns current Linear Agent setup and implemented behavior.
- `apps/conductor-cli/README.md` owns the CLI command and installation reference.
- `docs/conductor-cloud/` owns CLI verification and release operations.

Do not describe planned behavior as implemented. Update the owning document instead of
copying the same reference material into another README.

## Quality bar

- TypeScript with `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`.
- Avoid unsafe `any`, non-null assertions, and unchecked casts in production code. Parse external data with Zod at boundaries.
- Validate untrusted HTTP, webhook, provider, CLI, and configuration input at its boundary. Domain code does not hand-walk unknown JSON.
- Exhaustive `switch` over unions and enums with a `never` default check.
- Runtime imports stay at the top of the file. Use dynamic imports only when tooling or lazy loading requires them.
- Keep production source modules under ~500 lines. Do not mix ingress, orchestration, and persistence in one module.
- Test behavior at external, persistence, recovery, and domain boundaries. End-to-end scenarios use local HTTP doubles.

## Verify before you push

```sh
bun run typecheck
bun test
bun run lint
```

All three must be green.
