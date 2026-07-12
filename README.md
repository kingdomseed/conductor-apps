# Conductor Apps

Open-source apps that connect external tools to Conductor cloud workspaces through the public Conductor API. Each app is independent and shares a thin typed client library. The Linear Agent ships first; Slack and Conductor-to-Conductor orchestration are planned as separate apps.

## Linear Demo

![A Linear issue delegated to a Conductor cloud workspace and completed back in Linear](docs/assets/linear-to-conductor-demo.gif)

## Repository layout

```
apps/linear-agent/          # Linear Agent Session → Conductor cloud workspace bridge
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
