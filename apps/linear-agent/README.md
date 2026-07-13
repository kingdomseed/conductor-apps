# Conductor Linear Agent

This is the operator guide for the self-hosted Linear Agent implemented in this repository today. It sends Linear issues to Conductor cloud workspaces, posts final results back to the Agent Session, and continues owner follow-ups in the same Conductor conversation.

The complete multi-user, progress, pull-request, review, and hosted product direction lives in the repository [product plan](../../SPEC.md). This README documents shipped behavior only.

## Current behavior and limits

- One configured Linear user owns the deployment. Other users are rejected before a Conductor request is made.
- Follow-ups use the same Conductor workspace and session. This implementation does not provide active-turn steering.
- While work is active, the app retains at most one unsent follow-up. A newer follow-up replaces the older pending one.
- Linear receives the start acknowledgement and final response. Incremental semantic progress is not implemented yet.
- Stop durably cancels the Conductor session and waits for idle. The stopped run does not resume automatically.
- Per-user Conductor connections, lossless FIFO participation, verified PR artifacts, the GitHub review bridge, native custom-agent Diffs, PostgreSQL, and hosted administration are planned but not implemented here yet.

## How it works

1. Linear sends a webhook when the configured owner delegates an issue or sends a follow-up.
2. The agent acknowledges the event and posts a `thought` activity.
3. It creates or recovers a Conductor cloud workspace and stores `linear/<city>` as its workspace name to record that it came from Linear. Conductor names the Git branch separately.
4. It adds a signed **Open in Conductor** link to the Linear Agent Session.
5. It sends the Linear issue or follow-up to Conductor.
6. It posts Conductor's final answer back to Linear.

When the owner stops an active Linear Agent Session, the agent durably requests
Conductor session cancellation and waits for Conductor to become idle before
posting the final **Stopped** response. If the process restarts during message
delivery or cancellation, it reconciles and resumes that work from SQLite.

## Prerequisites

- A Conductor project and API key
- Linear workspace admin access
- A stable public HTTPS origin that forwards to the agent
- Bun 1.3 or newer

## Verified release path

The source-install path has been verified on macOS with Tailscale Funnel. The verification covered:

- Linear OAuth application creation and installation
- Public health checks, OAuth callbacks, and Agent Session webhooks
- Delegating an issue into one Conductor cloud workspace
- Posting the initial answer and a follow-up into the same Linear Agent Session
- Opening the signed **Open in Conductor** link in the Conductor desktop app

Other reverse proxies should work when they provide the same stable HTTPS routing. The application itself is a Bun service; the documented end-to-end installation path is macOS.

## Set up the agent

### 1. Install the repository

```sh
git clone https://github.com/kingdomseed/conductor-apps.git
cd conductor-apps
bun install --frozen-lockfile
cp apps/linear-agent/.env.example apps/linear-agent/.env
chmod 600 apps/linear-agent/.env
cd apps/linear-agent
```

Run the agent from this directory. Bun reads `.env` automatically; do not source it in your shell.

### 2. Create a public HTTPS endpoint

The agent serves HTTP on its local port. The public endpoint must forward every path on one stable HTTPS hostname to that port.

#### Tailscale Funnel

Start [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) in a separate terminal and leave it running:

```sh
tailscale funnel 3131
```

#### Other options

We tested Tailscale Funnel. Any reverse proxy should work if it provides a stable HTTPS origin and forwards every path to `http://localhost:3131`.

For Cloudflare, use a [remotely managed tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/) with a published application route. [Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/) use random URLs, so they do not provide the stable origin this agent requires.

Save the public HTTPS origin without a trailing slash. The examples below call it `PUBLIC_ORIGIN`. Replace that entire value, including the name, with the real origin. For example, replace `PUBLIC_ORIGIN/oauth/callback` with `https://agent.example.com/oauth/callback`. Set `PUBLIC_BASE_URL` in `.env` to the same origin. The tunnel port must match `PORT`, which defaults to `3131`.

### 3. Create a Linear OAuth application

In Linear, open **Settings → API → OAuth applications → New OAuth application**. Use [`linear-oauth-manifest.template.json`](./linear-oauth-manifest.template.json) as a field reference.

| Field | Value |
| --- | --- |
| Application name | `Conductor Agent` |
| Developer name | Your name or company |
| Developer URL | `PUBLIC_ORIGIN` |
| Redirect URI | `PUBLIC_ORIGIN/oauth/callback` |
| Public application | Off |
| Client credentials | Off |
| Webhooks | On |
| Webhook URL | `PUBLIC_ORIGIN/webhook` |
| Webhook events | **Agent Session events** only |

Create the application. Copy its client ID, client secret, and webhook signing secret into `.env`.

Linear's application form does not have a scopes field. The agent requests `read`, `write`, `app:assignable`, and `app:mentionable` when you install it in step 6.

### 4. Complete `.env`

Fill every required value in `.env`.

Generate two different app secrets. Run this command once for each value:

```sh
openssl rand -hex 32
```

Use one result for `ROUTING_MARKER_SIGNING_SECRET` and the other for `TOKEN_ENCRYPTION_KEY`.

| Variable | Value |
| --- | --- |
| `LINEAR_OAUTH_CLIENT_ID` | Client ID from the Linear OAuth application |
| `LINEAR_OAUTH_CLIENT_SECRET` | Client secret from the Linear OAuth application |
| `LINEAR_WEBHOOK_SIGNING_SECRET` | Webhook signing secret from the same application |
| `LINEAR_ORGANIZATION_ID` | Linear organization UUID from the query below |
| `LINEAR_OWNER_USER_ID` | Linear user UUID from the query below |
| `CONDUCTOR_API_KEY` | Conductor API key |
| `ROUTING_MARKER_SIGNING_SECRET` | First generated secret |
| `TOKEN_ENCRYPTION_KEY` | Second generated secret |
| `PUBLIC_BASE_URL` | HTTPS origin from step 2 |

#### Set the Linear workspace and owner

The agent needs to know which Linear workspace and user may start sessions. These IDs stay in `.env` for the life of the deployment.

The OAuth application cannot identify its owner before it is installed. Use a Linear personal API key for the following setup query. Create one under **Settings → Security & access** if needed. The running agent uses the OAuth installation from step 6.

Replace `YOUR_PERSONAL_API_KEY` in this command:

```sh
curl -sS https://api.linear.app/graphql \
  -H 'Content-Type: application/json' \
  -H 'Authorization: YOUR_PERSONAL_API_KEY' \
  --data '{"query":"query { viewer { id organization { id name } } }"}'
```

Set `LINEAR_OWNER_USER_ID` to `viewer.id` and `LINEAR_ORGANIZATION_ID` to `viewer.organization.id`.

#### Confirm Conductor project access

Replace `YOUR_CONDUCTOR_API_KEY` in this command:

```sh
curl -sS https://api.conductor.build/v0/projects \
  -H 'Authorization: Bearer YOUR_CONDUCTOR_API_KEY'
```

The agent sends the first page of available project Git remotes to Linear's `issueRepositorySuggestions` API and uses the first returned match. The product plan replaces this with complete pagination, access checks, confidence handling, and ambiguity elicitation.

The remaining variables are optional:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3131` | Local HTTP port |
| `DB_PATH` | `./data/linear-agent.sqlite` | SQLite database path |
| `CONDUCTOR_INITIAL_INSTRUCTION` | Built-in task instruction | Text prepended to each Linear prompt |
| `CONDUCTOR_STATUS_POLL_MS` | `2000` | Workspace polling interval |
| `CONDUCTOR_STATUS_TIMEOUT_MS` | `1800000` | Workspace startup timeout |
| `CONDUCTOR_SESSION_POLL_MS` | `2000` | Session polling interval |
| `CONDUCTOR_SESSION_TIMEOUT_MS` | `1800000` | Session completion timeout |
| `OUTBOX_POLL_MS` | `1000` | Linear writeback polling interval |

### 5. Start the server

Return to the terminal in `conductor-apps/apps/linear-agent`:

```sh
bun run start
```

Leave the server running. Startup stops with an error if a required value is missing or the Conductor API key is invalid.

The agent provides a `/health` endpoint. Check it locally first:

```sh
curl -sS http://localhost:3131/health
```

Then check the same endpoint through the public origin:

```sh
curl -sS PUBLIC_ORIGIN/health
```

A healthy response starts with `{"ok":true`.

### 6. Install the agent in Linear

Open this URL in a browser after replacing `PUBLIC_ORIGIN`:

```text
PUBLIC_ORIGIN/oauth/authorize
```

Approve the installation as a Linear workspace admin. Linear creates the assignable app user and returns the OAuth tokens the agent needs.

### 7. Use the agent

In Linear, delegate an issue to **Conductor Agent**. The Agent Session should show a `thought`, followed by Conductor's answer and an **Open in Conductor** link.

Send follow-ups in the same Agent Session to continue in the same Conductor workspace.

## Keep it running

The agent and Tailscale Funnel must remain running to receive Linear webhooks. How you keep them running depends on the machine that hosts them. After a restart, repeat the local and public health checks.

Keep the same `PUBLIC_BASE_URL`. If it changes, update the redirect URI and webhook URL in the Linear OAuth application before restarting the agent. Existing **Open in Conductor** links that use the old origin will stop working.

Keep `.env` and the SQLite database on persistent storage. Keep `TOKEN_ENCRYPTION_KEY` unchanged so the agent can read its stored OAuth tokens. Keep `ROUTING_MARKER_SIGNING_SECRET` unchanged so existing **Open in Conductor** links remain valid.

Back up `.env` using storage that protects secrets. Create a consistent SQLite backup while the agent is running with:

```sh
sqlite3 data/linear-agent.sqlite ".backup 'linear-agent-backup.sqlite'"
```

## Stored data and access

The SQLite database stores encrypted Linear OAuth tokens, run and turn state,
pending cancellation and Linear writes, webhook delivery records, and single-use
OAuth state values. The database file uses owner-only permissions where the
filesystem supports them.

The app reads the Conductor API key from `.env` and never copies it to SQLite.

Only `LINEAR_OWNER_USER_ID` inside `LINEAR_ORGANIZATION_ID` can start or continue a session. Other users receive a rejection in Linear, and the agent makes no Conductor request for them.

The **Open in Conductor** URL contains a signed routing marker. The app verifies the signature and stored owner, workspace, and session IDs before redirecting to Conductor.

## Troubleshooting

### The public URL cannot reach the agent

Run `curl -sS http://localhost:3131/health`. If it fails, the agent is not running on port `3131`.

If the local check works, run `curl -sS PUBLIC_ORIGIN/health`. If the public check fails, the tunnel or reverse proxy is not forwarding that origin to the agent's port. Confirm that the proxy uses the same port as `PORT` and that `PUBLIC_BASE_URL` matches the public origin exactly.

### Webhooks return 401

Copy the webhook signing secret from the Linear OAuth application into `LINEAR_WEBHOOK_SIGNING_SECRET`. Also confirm that the server clock is correct; Linear rejects stale signed timestamps.

### A Conductor workspace fails during setup

Fix the Conductor project's setup script. Then remove **Conductor Agent** from the Linear issue, archive the failed Agent Session, and assign **Conductor Agent** again. A failed session does not retry in a second workspace.

### Linear token refresh fails

Open `PUBLIC_ORIGIN/oauth/authorize` and approve the installation again to replace the stored token bundle.

### Find the database

The database is at `DB_PATH`. Its default location is `apps/linear-agent/data/linear-agent.sqlite` when the server starts from `apps/linear-agent`. SQLite may create `-wal` and `-shm` files beside it.

## Uninstall

1. In Linear, open **Settings → API → OAuth applications** and revoke or delete the application.
2. Stop the server and tunnel.
3. Remove the SQLite database and any `-wal` or `-shm` files beside it.
