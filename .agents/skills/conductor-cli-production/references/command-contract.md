# Command Contract

## Remote operation registry

Each hosted API operation is defined once in the shared client with:

- exact OpenAPI operation ID, HTTP method, and path template;
- parsed input and passthrough response schemas;
- effect classification and retry safety;
- one request builder used by execution and dry-run preview.

The coverage gate compares this registry with the current live OpenAPI document in both
directions. A missing, extra, method-mismatched, or path-mismatched operation fails the
gate. The live document is fetched during the gate and is never written into the tracked
tree.

## Leaf command registry

Every public leaf command has one typed record containing its command path, purpose,
examples, effect classification, output mode, and API operation IDs. Help generation,
dry-run checks, documentation checks, and coverage checks consume this record instead of
scanning Commander source.

Framework and composite commands list no direct operation only when their contract makes
that explicit. Composite workflows declare every operation they may call.

## Observable invariants

- Identical arguments produce identical output regardless of TTY state.
- `--json` writes exactly one lossless envelope; following streams use NDJSON.
- Errors retain stable kinds and exit codes without exposing debug or secret material.
- Mutations use the same request builder for redacted `--dry-run` and execution.
- Destructive commands require explicit confirmation flags.
- Help is layered and every leaf command owns copy-pasteable examples.
- No command prompts, reads local Conductor state, or silently changes output mode.

Goldens protect deterministic public behavior, not internal implementation. Focused unit
and integration tests cover branch logic, retries, cancellation, schema drift, and stateful
fake-server behavior.
