# Conductor Cloud CLI

`conductor-cloud` is a headless TypeScript CLI for the hosted Conductor Cloud API at
`https://api.conductor.build`. It creates and controls remote cloud workspaces. It never
discovers, invokes, configures, or falls back to the Conductor application or a Conductor
CLI installed on the same computer.

Version 0.1 is prepared for release but is not published. The repository build produces a
self-contained Bun package and native candidates for Darwin and Linux on arm64 and x64.

## Install a prepared candidate

The npm tarball requires Bun 1.3 or newer. It contains no workspace dependency and ignores
`.env` and `bunfig.toml` files in the caller's current directory.

```sh
bun add --global ./dist/conductor-cloud-release/conductor-cloud-npm.tgz
conductor-cloud --version
```

Native candidates can be copied onto `PATH` after selecting the matching platform and
architecture:

```sh
install -m 755 dist/conductor-cloud-release/conductor-cloud-darwin-arm64 \
  "$HOME/.local/bin/conductor-cloud"
conductor-cloud --help
```

The prepared native candidates are unsigned until the protected release workflow is
explicitly approved. npm, GitHub Releases, signing, notarization, and Homebrew publication
are not performed by the normal build or pull-request workflow.

## Authenticate

The only credential source is `CONDUCTOR_API_KEY`:

```sh
export CONDUCTOR_API_KEY="your-api-key"
conductor-cloud whoami
conductor-cloud doctor
```

Optional environment variables are:

- `CONDUCTOR_API_URL`: hosted or staging API origin; HTTPS is required outside tests.
- `CONDUCTOR_SESSION_ID`: forwarded as `X-Conductor-Session-Id` for request correlation.
- `CONDUCTOR_REQUEST_TIMEOUT_MS`: positive per-request timeout in milliseconds; default
  `30000`.

There are no profiles, prompts, Keychain entries, local daemons, local job databases, or
TTY-dependent modes.

## Command surface

```text
whoami                         doctor
projects list|get              workspaces list|create|get|rename|archive|status|wait
sessions list|create|get|rename|status|wait|cancel
messages list|get|send         transcripts query
run                            openapi|version|help
```

Every leaf has examples in its help:

```sh
conductor-cloud help workspaces create
conductor-cloud help messages send
```

Common remote workflows:

```sh
conductor-cloud projects list --all
conductor-cloud workspaces create --repository https://github.com/acme/repo \
  --name background-task --agent codex --model current-model --wait
conductor-cloud messages send --session session_123 --text "Run the tests" --wait
conductor-cloud run --project project_123 --text "Summarize the repository"
```

`run` creates a workspace, waits for readiness, captures a transcript baseline, sends the
task, and waits for correlated final-answer evidence. It leaves the workspace active by
default. Add `--archive-on-complete` only when cleanup is intended.

List commands accept `--limit`, `--offset`, and bounded `--all`. Message listing also
accepts `--after`; `--follow` emits NDJSON until interrupted and exits 130 on a clean
interrupt. Wait operations default to 30 minutes with a two-second polling interval.

## Machine output

`--json` emits exactly one deterministic envelope. Remote fields remain lossless in
`data`:

```json
{"data":{"id":"project_123"},"meta":{"command":"projects get"},"ok":true}
```

Failures also go to stdout in JSON mode and return a nonzero exit. Redacted diagnostics
are written to stderr only with `--debug`. `openapi --raw` is the sole raw streaming
exception. Human output is color-free and does not change when stdout is piped.

| Exit | Meaning |
| ---: | --- |
| 0 | success |
| 1 | unexpected internal failure |
| 2 | usage or input validation |
| 3 | not found |
| 4 | authentication or permission |
| 5 | other API failure or schema drift |
| 6 | conflict |
| 7 | rate limited |
| 8 | network or timeout |
| 10 | configuration |
| 130 | interrupted |

## Safety and dry runs

All mutations accept `--dry-run`. Preview and execution use the same request builder;
previews retain operation, path, field names, lengths, and hashes while removing API keys,
environment values, message text, and other sensitive bodies. Archive and cancel require
`--yes` unless they are dry runs. Mutations are never automatically retried.

```sh
conductor-cloud workspaces create --project project_123 --env-file env.json --dry-run
conductor-cloud messages send --session session_123 --file prompt.md --dry-run
conductor-cloud workspaces archive workspace_123 --yes
```

## Development and quality gates

The project process is tracked in `.agents/skills/conductor-cli-production/`. The umbrella
gate is diagnostic and never auto-fixes or updates goldens:

```sh
bun run cli:shipcheck
```

It verifies the frozen toolchain, dependency audit, types, tests, Biome, four native
targets, fresh package installation, recursive help, live OpenAPI coverage, compiled
artifact behavior against a stateful fake hosted API, every registered example, failure
semantics, retry safety, interruption, and secret scanning. Its sanitized working proofs
are written only under the ignored `.context/conductor-cloud-quality/` directory.

Live acceptance is separate, explicit, and mutating. It uses the exact compiled artifact,
creates a uniquely named disposable hosted workspace, and archives it in cleanup:

```sh
bun run cli:live-acceptance
```

Do not run live acceptance without authorization to create and archive remote hosted
resources. See [RELEASE.md](RELEASE.md) for protected release preparation.
