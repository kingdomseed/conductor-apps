# Conductor Apps

Open-source tools that connect to remote Conductor Cloud workspaces through the public hosted API. Each app is independent and shares one typed remote client. Nothing in this repository discovers, invokes, or falls back to a local Conductor installation.

## Conductor Cloud CLI

`conductor-cloud` is the headless TypeScript CLI for creating, accessing, and using remote Conductor Cloud workspaces from scripts, agents, and other applications. It covers the complete public API plus stateless wait, follow, send-and-wait, and end-to-end run workflows.

See [the CLI documentation](docs/conductor-cloud/README.md) for commands, configuration, development builds, and verification.

## Linear Demo

![A Linear issue delegated to a Conductor cloud workspace and completed back in Linear](docs/assets/linear-to-conductor-demo.gif)

## Repository layout

```
apps/linear-agent/          # Linear Agent Session → Conductor cloud workspace bridge
apps/conductor-cli/         # Standalone remote Conductor Cloud CLI
packages/conductor-client/  # Thin typed Conductor public-API client
```

Install and operate the Linear Agent from [`apps/linear-agent/README.md`](apps/linear-agent/README.md).

## Development

```sh
bun install
bun run typecheck
bun test
bun run lint
```

Requires Bun ≥ 1.3.

## License

MIT. See [LICENSE](LICENSE).
