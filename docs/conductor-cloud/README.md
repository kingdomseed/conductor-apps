# Conductor Cloud CLI development and verification

The canonical user, installation, configuration, command, output, and exit-code reference
is [`apps/conductor-cli/README.md`](../../apps/conductor-cli/README.md). This document covers
repository development and verification only.

The CLI is remote-only: it calls the hosted Conductor API and never discovers, invokes, or
falls back to the local Conductor application.

## Repository toolchain

The repository pins Bun 1.3.14. Install the frozen dependency graph from the repository
root:

```sh
bun install --frozen-lockfile
```

## Verify a release candidate

Run the non-mutating umbrella gate:

```sh
bun run cli:shipcheck
```

The shipcheck verifies the frozen toolchain, dependency audit, types, tests, Biome, four
native targets, fresh package installation, recursive help, live OpenAPI coverage,
compiled behavior against a stateful fake hosted API, registered help examples, failure
semantics, retry safety, interruption, and secret scanning. It does not publish, sign,
notarize, or update goldens.

Sanitized proofs are written under the ignored
`.context/conductor-cloud-quality/` directory.

## Run live acceptance

Live acceptance is separate, explicit, and mutating:

```sh
bun run cli:live-acceptance
```

It uses the compiled artifact, creates a uniquely named hosted workspace, and archives it
during cleanup. Do not run it without authorization to create and archive remote Conductor
resources.

See the live [API guide](https://api.conductor.build/v0/),
[OpenAPI document](https://api.conductor.build/v0/openapi.json), and
[release preparation guide](RELEASE.md).
