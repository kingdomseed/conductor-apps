# Conductor Apps

Open-source tools for remote Conductor Cloud workspaces. The apps share one typed client for the hosted API at [`api.conductor.build`](https://api.conductor.build/v0/); they do not discover or fall back to a local Conductor installation.

## Documentation

- [`SPEC.md`](SPEC.md) is the product plan and implementation direction for Conductor for Linear.
- [`apps/linear-agent/README.md`](apps/linear-agent/README.md) documents the self-hosted Linear Agent that exists in this repository today, including its current limitations and setup.
- [`apps/conductor-cli/README.md`](apps/conductor-cli/README.md) is the command and installation reference for `conductor-cloud`.
- [`docs/conductor-cloud/README.md`](docs/conductor-cloud/README.md) covers CLI verification and release preparation.

Product direction belongs in `SPEC.md`. Operational READMEs describe implemented behavior only.

## Conductor Cloud CLI

`conductor-cloud` is a non-interactive TypeScript CLI for creating and controlling remote Conductor Cloud workspaces from scripts, agents, and other applications. See the [CLI reference](apps/conductor-cli/README.md).

## Linear Agent

![A Linear issue delegated to a Conductor cloud workspace and completed back in Linear](docs/assets/linear-to-conductor-demo.gif)

## Repository layout

```
apps/linear-agent/          # Linear Agent Session → Conductor cloud workspace bridge
apps/conductor-cli/         # Standalone remote Conductor Cloud CLI
packages/conductor-client/  # Thin typed Conductor public-API client
```

The Linear Agent currently ships as a source-installed, owner-bound service. Its [setup guide](apps/linear-agent/README.md) describes that implementation; the [product plan](SPEC.md) describes the direct path from this baseline to the multi-user, PR, review, and hosted product.

## Development

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bun run lint
```

Repository development uses Bun 1.3.14.

## License

MIT. See [LICENSE](LICENSE).
