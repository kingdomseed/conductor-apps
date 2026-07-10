# Conductor Linear Agent

Self-host a private Linear Agent that hands work to Conductor cloud workspaces and writes the answer back into the Linear Agent Session.

## What this is

Delegate a Linear issue to the agent (or mention it). The app creates a Conductor cloud workspace, lets the agent work there, and posts the final answer into the same Linear Agent Session, including an **Open in Conductor** link. Follow-ups in that session continue the same Conductor conversation. Only the configured Linear owner can launch or steer sessions.

Lifecycle:

1. Linear sends an Agent Session webhook (`created` or a follow-up `prompted`).
2. The app acknowledges quickly, then emits a `thought` activity so the session looks alive.
3. It creates (or recovers) a Conductor cloud workspace in your configured project, then renames it from Conductor's default `Conductor/<city>` to `linear/<city>` (best-effort; rename failure never fails the run).
4. It attaches one signed **Open in Conductor** external URL on the Agent Session.
5. When the workspace is ready, it sends the normalized prompt to the Conductor session.
6. On genuine completion it writes a `response` activity (or a single actionable `error` on failure).

## Prerequisites

- A Conductor account, API key, and the Conductor project id that should receive new workspaces
- Linear workspace admin rights (to create a private OAuth application and approve the install)
- A public HTTPS URL that can reach this process (for OAuth callbacks and webhooks)
- Bun ≥ 1.3

## Install in about 15 minutes

### 1. Clone and install

```sh
git clone <this-repo-url>
cd <repo>
bun install
cp apps/linear-agent/.env.example apps/linear-agent/.env
```

Edit `apps/linear-agent/.env` in later steps. Run the server from `apps/linear-agent` (or set `DB_PATH` absolutely if you start it elsewhere).

### 2. Get a public HTTPS URL

Linear must reach `/webhook` and `/oauth/callback` over HTTPS. Two common local recipes (use the same port as `PORT`, default `3131`):

**Tailscale Funnel** — expose the listen port on your Tailnet:

```sh
# Docs: https://tailscale.com/kb/1223/funnel
tailscale funnel 3131
```

Use the printed `https://…` hostname as `PUBLIC_BASE_URL`.

**Cloudflare Tunnel** — temporary public URL to localhost:

```sh
# Docs: https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/
cloudflared tunnel --url http://localhost:3131
```

Use the printed `https://….trycloudflare.com` URL as `PUBLIC_BASE_URL`.

Any stable public HTTPS reverse proxy works the same way: point it at the local port and set `PUBLIC_BASE_URL` to that origin (no trailing slash).

### 3. Create the Linear OAuth application

In Linear: **Settings → API → Applications → New application**. Use [`linear-oauth-manifest.template.json`](./linear-oauth-manifest.template.json) as the field reference (replace `https://agent.example.com` with your `PUBLIC_BASE_URL`).

| Field | Value |
| --- | --- |
| Application name | `Conductor Agent` |
| Developer name | Your name or company |
| Developer URL | `https://YOUR_DOMAIN` |
| Redirect URI | `https://YOUR_DOMAIN/oauth/callback` |
| Public | Off |
| Webhooks | On |
| Webhook URL | `https://YOUR_DOMAIN/webhook` |
| Webhook category | **Agent session events** only |
| Scopes | `read,write,app:assignable,app:mentionable` |

After create, copy the **Client ID**, **Client Secret**, and **Webhook signing secret** into `.env`. Leave client-credentials off; install uses the authorization-code flow with `actor=app`.

### 4. Set environment variables

Copy `apps/linear-agent/.env.example` to `apps/linear-agent/.env` (if you have not already) and fill every required value. Generate the two app secrets with:

```sh
openssl rand -hex 32
```

| Variable | Required | Meaning |
| --- | --- | --- |
| `LINEAR_OAUTH_CLIENT_ID` | yes | OAuth Client ID from the Linear application |
| `LINEAR_OAUTH_CLIENT_SECRET` | yes | OAuth Client Secret |
| `LINEAR_WEBHOOK_SIGNING_SECRET` | yes | Webhook signing secret from the same application |
| `LINEAR_ORGANIZATION_ID` | yes | Linear organization UUID this install is bound to |
| `LINEAR_OWNER_USER_ID` | yes | Linear user UUID allowed to launch and steer sessions |
| `CONDUCTOR_API_KEY` | yes | Conductor API key (validated at startup via `GET /me`) |
| `CONDUCTOR_PROJECT_ID` | yes | Conductor project that receives new workspaces |
| `ROUTING_MARKER_SIGNING_SECRET` | yes | ≥32 bytes; HMAC for **Open in Conductor** markers |
| `TOKEN_ENCRYPTION_KEY` | yes | ≥32 bytes; encrypts Linear OAuth tokens at rest |
| `PUBLIC_BASE_URL` | yes | Public `https://` origin (required outside loopback) |
| `PORT` | no | Listen port (default `3131`) |
| `DB_PATH` | no | SQLite file path (default `./data/linear-agent.sqlite`) |
| `CONDUCTOR_INITIAL_INSTRUCTION` | no | Standing instruction prepended to each prompt |
| `CONDUCTOR_STATUS_POLL_MS` | no | Workspace status poll interval (default `2000`) |
| `CONDUCTOR_STATUS_TIMEOUT_MS` | no | Workspace ready timeout (default `1800000`) |
| `CONDUCTOR_SESSION_POLL_MS` | no | Session status poll interval (default `2000`) |
| `CONDUCTOR_SESSION_TIMEOUT_MS` | no | Session completion timeout (default `1800000`) |
| `OUTBOX_POLL_MS` | no | Linear writeback outbox poll interval (default `1000`) |
| `CONDUCTOR_BRANCH` | no | Test override only; omit for the project's default branch |

**Linear organization and user ids.** Query Linear GraphQL as yourself:

```graphql
query {
  viewer {
    id
    organization {
      id
      name
    }
  }
}
```

Set `LINEAR_OWNER_USER_ID` to `viewer.id` and `LINEAR_ORGANIZATION_ID` to `viewer.organization.id`.

### 5. Start the server

From `apps/linear-agent`:

```sh
bun run start
```

Confirm health:

```sh
curl -sS "$PUBLIC_BASE_URL/health"
```

Startup fails fast if any required secret is missing, and it validates `CONDUCTOR_API_KEY` with Conductor `GET /me` before accepting traffic.

### 6. Install into Linear

As a Linear workspace admin, open:

```text
https://YOUR_DOMAIN/oauth/authorize
```

Approve the install. The flow uses `actor=app` so Linear creates the assignable/mentionable app user and returns the workspace token bundle the agent needs.

### 7. First success

In Linear, delegate any issue to **Conductor Agent** (or mention it). Watch the Agent Session: a `thought` appears first, then a `response` with the answer and an **Open in Conductor** link once the Conductor session finishes.

## Configuration reference

| Variable | Default | Notes |
| --- | --- | --- |
| `LINEAR_OAUTH_CLIENT_ID` | — | Required |
| `LINEAR_OAUTH_CLIENT_SECRET` | — | Required |
| `LINEAR_WEBHOOK_SIGNING_SECRET` | — | Required; must match the Linear application |
| `LINEAR_ORGANIZATION_ID` | — | Required; install is rejected for other orgs |
| `LINEAR_OWNER_USER_ID` | — | Required; non-owners get a polite rejection activity |
| `CONDUCTOR_API_KEY` | — | Required; process memory only, never written to SQLite |
| `CONDUCTOR_PROJECT_ID` | — | Required; no default project |
| `ROUTING_MARKER_SIGNING_SECRET` | — | Required; ≥32 bytes; keep stable across restarts |
| `TOKEN_ENCRYPTION_KEY` | — | Required; ≥32 bytes; AES-256-GCM for Linear tokens |
| `PUBLIC_BASE_URL` | — | Required; `https://` outside loopback; no trailing slash |
| `PORT` | `3131` | HTTP listen port |
| `DB_PATH` | `./data/linear-agent.sqlite` | Single SQLite file (WAL sidecars alongside it) |
| `CONDUCTOR_INITIAL_INSTRUCTION` | work-the-task default | Prepended to the normalized Linear prompt |
| `CONDUCTOR_STATUS_POLL_MS` | `2000` | Workspace status polling |
| `CONDUCTOR_STATUS_TIMEOUT_MS` | `1800000` | 30 minutes |
| `CONDUCTOR_SESSION_POLL_MS` | `2000` | Session status polling |
| `CONDUCTOR_SESSION_TIMEOUT_MS` | `1800000` | 30 minutes |
| `OUTBOX_POLL_MS` | `1000` | Linear writeback outbox polling |
| `CONDUCTOR_BRANCH` | unset | Test-only branch override |

## Security model

**Stored in SQLite** (`DB_PATH`): encrypted Linear OAuth access/refresh tokens, run and turn state, outbox rows, webhook delivery audit rows, and single-use OAuth CSRF states. The database file is created with owner-only permissions where the filesystem allows it.

**Never stored:** your Conductor API key. It is read from the environment, held in process memory, and validated once at startup with `GET /me` (`authMethod: "api-key"`). Only the returned Conductor user id is bound onto runs as the Conductor owner.

**Owner binding:** only `LINEAR_OWNER_USER_ID` inside `LINEAR_ORGANIZATION_ID` can create or continue sessions. Other Linear users who prompt the agent receive a visible explanation that this deployment is owner-bound; no Conductor call is made for them.

**Open in Conductor:** the external URL on the Agent Session is an app-owned HTTPS link to `/open` carrying an HMAC-signed routing marker (organization, agent session, workspace, session, Linear owner, Conductor owner). Clicks go through `/open` so the app can verify the signature and durable run bindings before redirecting to the stored `conductor://` deep link. The raw deep link is not published as the Linear external URL.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Webhook returns 401 | `LINEAR_WEBHOOK_SIGNING_SECRET` does not match the Linear application, or Linear's signed timestamp is stale (clock skew / replay). Re-copy the signing secret and confirm the server clock is accurate. |
| Session marked unresponsive | Linear cannot reach your webhook URL. Confirm the tunnel or reverse proxy is up, `PUBLIC_BASE_URL` matches it, and `/health` is reachable from outside. |
| Conductor workspace setup-script failure | The Linear `error` activity includes the setup log line. Fix the project's setup script in Conductor, then start a **new** Agent Session (do not expect the failed run to retry into a second workspace). |
| Token refresh failures | The stored refresh token is invalid or revoked. Re-run `https://YOUR_DOMAIN/oauth/authorize` as an admin to install a fresh token bundle. |
| Where is the database? | Path from `DB_PATH` (default `./data/linear-agent.sqlite` relative to the process working directory), plus `-wal` / `-shm` sidecars when WAL is active. |

## Uninstall

1. In Linear Settings → API → Applications, revoke or delete the OAuth application.
2. Stop the server process.
3. Delete the SQLite file at `DB_PATH` (and its `-wal` / `-shm` sidecars if present).

## Roadmap

v1.1 will add per-user Conductor account linking using Linear's auth signal so each launcher can use their own Conductor identity. A later release will add the `live` streaming progress level; v1 ships the `completion` level only.
