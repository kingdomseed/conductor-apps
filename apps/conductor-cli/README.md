# Conductor Cloud CLI

`conductor-cloud` is a non-interactive CLI for the hosted Conductor Cloud API. It creates
and controls remote workspaces, sessions, messages, and transcripts from scripts, agents,
and other applications.

It does not connect to the local Conductor app, invoke a locally installed Conductor CLI,
or fall back to local state.

## Requirements

- Bun 1.3 or newer for the packaged CLI
- Bun 1.3.14 for repository development and release verification
- a Conductor Cloud API key in `CONDUCTOR_API_KEY`
- HTTPS access to `https://api.conductor.build`

## Install

The npm package is not currently published. Build and install a local candidate using the
instructions below.

After npm publication, install the package with Bun:

```sh
bun add --global conductor-cloud
conductor-cloud --version
conductor-cloud whoami
conductor-cloud projects list --all
```

## Run from source

From the repository root:

```sh
bun install --frozen-lockfile
export CONDUCTOR_API_KEY="your-api-key"

bun run cli -- whoami
bun run cli -- projects list --all
```

The CLI deliberately ignores ambient `.env` and `bunfig.toml` files. Export credentials in
the process environment or inject them through your process runner.

## Build and install a local candidate

Build the npm tarball and native binaries:

```sh
bun run cli:release-build
```

Install the self-contained package with Bun:

```sh
bun add --global ./dist/conductor-cloud-release/conductor-cloud-npm.tgz
conductor-cloud --version
```

Or install the native binary on an Apple Silicon Mac:

```sh
install -m 755 ./dist/conductor-cloud-release/conductor-cloud-darwin-arm64 \
  "$HOME/.local/bin/conductor-cloud"
conductor-cloud --help
```

The repository also builds Darwin x64, Linux arm64, and baseline Linux x64 candidates.

## Configuration

`CONDUCTOR_API_KEY` is the only credential source.

| Variable | Purpose |
| --- | --- |
| `CONDUCTOR_API_KEY` | Required API key sent to the hosted service. |
| `CONDUCTOR_API_URL` | Optional hosted or staging API origin. HTTPS is required outside loopback tests. |
| `CONDUCTOR_SESSION_ID` | Optional value forwarded as `X-Conductor-Session-Id`. |
| `CONDUCTOR_REQUEST_TIMEOUT_MS` | Positive per-request timeout in milliseconds. Default: `30000`. |

The CLI never prompts interactively. There are no profiles, Keychain entries, local
daemons, or local job databases.

## Find and run commands

Running the root command or a command group prints layered help:

```sh
conductor-cloud
conductor-cloud workspaces
conductor-cloud help workspaces create
conductor-cloud help messages send
```

The main command groups are:

```text
whoami                         doctor
projects list|get              workspaces list|create|get|rename|archive|status|wait
sessions list|create|get|rename|status|wait|cancel
messages list|get|send         transcripts query
run                            openapi|version|help
```

Common workflows:

```sh
# Create a workspace and wait until it is ready.
conductor-cloud workspaces create \
  --repository https://github.com/acme/repo \
  --name background-task \
  --agent codex \
  --wait

# Send work to an existing session and wait for its correlated final answer.
conductor-cloud messages send \
  --session session_123 \
  --text "Run the tests" \
  --wait

# Run the complete stateless workflow.
conductor-cloud run \
  --project project_123 \
  --text "Summarize the repository"
```

`run` creates a workspace, waits for readiness, records a transcript baseline, sends the
task, and waits for correlated completion. It leaves the workspace active unless
`--archive-on-complete` is supplied.

Archive and cancel require `--yes`. Every mutation supports `--dry-run`:

```sh
conductor-cloud workspaces create --project project_123 --dry-run
conductor-cloud messages send --session session_123 --file prompt.md --dry-run
conductor-cloud workspaces archive workspace_123 --yes
```

## Output for automation

Use `--json` to receive one deterministic envelope on stdout:

```json
{"data":{"gitRemote":"https://github.com/acme/repo.git","id":"project_123","name":"Example"},"meta":{"command":"projects get"},"ok":true}
```

JSON failures also go to stdout and return a nonzero exit code. Redacted diagnostics use
stderr only when `--debug` is enabled. `openapi --raw` is the single exception: it streams
the exact remote OpenAPI document.

`messages list --follow` emits NDJSON until interrupted. A clean interruption exits 130.
Human output is color-free and does not change when stdout is piped.

## Exit codes

| Code | Meaning |
| ---: | --- |
| 0 | Success |
| 1 | Unexpected internal failure |
| 2 | Usage or input validation |
| 3 | Not found |
| 4 | Authentication or permission |
| 5 | Other API failure or schema drift |
| 6 | Conflict |
| 7 | Rate limited |
| 8 | Network or timeout |
| 10 | Configuration |
| 130 | Interrupted |

## Verify changes

From the repository root:

```sh
bun run typecheck
bun test
bun run lint
bun run cli:shipcheck
```

`cli:shipcheck` builds fresh artifacts, runs every leaf command against a stateful fake
hosted API, checks the live OpenAPI operation inventory, executes registered help examples, and
scans artifacts and sanitized proofs for secrets. It never publishes or updates goldens.

See the live [API guide](https://api.conductor.build/v0/),
[OpenAPI document](https://api.conductor.build/v0/openapi.json),
[development and verification guide](../../docs/conductor-cloud/README.md), and
[release preparation guide](../../docs/conductor-cloud/RELEASE.md).
