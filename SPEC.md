# Conductor Apps — Linear Agent v1 Specification

This document is the build contract for the open-source, self-host/sideload Linear
Agent app that connects Linear Agent Sessions to Conductor cloud workspaces. Every
implementation task in this repo builds against this spec. It encodes the settled
Wayfinder decisions (SID-33 through SID-38), the live-verified behavior of the
SID-37 prototype, and the findings of two independent audits of that prototype.

The golden behavioral reference is the prototype at
`~/conductor/workspaces/Conductor Apps/cape-town/.context/prototypes/sid-37-live-harness/`
(read-only; never import from it). Its README documents the live-proven sequence and
its `startup-failure.test.ts` is the behavioral contract to port. We keep the
prototype's *behavior* and discard its *structure*.

## 1. Product behavior

1. A Linear user delegates an issue to (or mentions) the agent. Linear sends an
   `AgentSessionEvent` webhook (`created`) to the app.
2. The app acks within 5 seconds, emits a Linear `thought` activity within 10
   seconds, creates a Conductor cloud workspace (`POST /v0/workspaces`), and
   attaches one HMAC-signed app-owned `Open in Conductor` external URL. Freshly
   created workspaces are renamed from Conductor's default `Conductor/<city>`
   to `linear/<city>` so their Linear origin is visible in the Conductor UI
   (best-effort; a rename failure never fails the run).
3. When the workspace is `ready`, the app sends the normalized prompt to the
   returned Conductor session (`POST /v0/sessions/{sessionId}/messages`).
4. The app polls session status; on genuine completion it writes the agent's final
   answer back to the Linear Agent Session as a `response` activity with the
   Conductor deep link.
5. Owner follow-ups in the same Agent Session (`prompted`) route to the same
   Conductor session. Non-owner prompts are rejected with a visible, polite
   owner-bound explanation.
6. Every failure produces exactly one visible Linear `error` activity with an
   actionable message. **No trigger is ever silently dropped.**

## 2. Non-goals for v1

- No Linear integration-directory listing (self-host/sideload only).
- No Slack app, no Conductor-to-Conductor orchestration (separate future apps).
- No `live` streaming interactivity level; v1 ships the `completion` level.
- No per-user Conductor credential linking yet (see §7 Auth): v1 is explicitly
  single-owner. The data model must not preclude per-user linking (v1.1).

## 3. Repository layout

Bun workspace monorepo (matches SID-33: independent apps + thin shared client):

```
package.json                  # bun workspaces: ["packages/*", "apps/*"]
tsconfig.base.json
biome.json
SPEC.md
README.md                     # repo-level: what Conductor Apps is, points to app
packages/conductor-client/    # thin typed Conductor public-API client
  src/index.ts …
  test/
apps/linear-agent/
  src/
    index.ts                  # entry: config → db → workers → HTTP
    config.ts                 # env parsing; fail fast on ALL required secrets
    crypto/                   # access/refresh token encryption at rest
    http/                     # Bun.serve router
      health.ts               # /healthz
      oauth.ts                # Linear actor=app install flow + callback
      open.ts                 # signed /open redirect
      responses.ts
      server.ts
      webhooks.ts             # POST /webhooks/linear ingress
    webhooks/                 # HMAC verify, freshness, delivery audit, parse
    routing/                  # signed /open marker build/verify
    linear/                   # GraphQL client, OAuth token exchange, schemas
    domain/                   # Run, Turn, Phase types + transitions (pure)
    db/                       # sqlite schema, versioned migrations, repositories
    outbox/                   # generic durable side-effect outbox + retry worker
    runs/                     # claim, owner policy, lifecycle orchestration
      provision.ts            # create/recover workspace, attach link, wait ready
      provision-target.ts     # target bind + workspace-ready wait helpers
      poller.ts               # session-completion monitor
      writeback.ts            # Linear thought/response/error via outbox
    prompt/                   # promptContext normalization → concise Markdown
  test/                       # one file per scenario + shared harness kit
  linear-oauth-manifest.template.json
  README.md                   # the sideload install guide (§10)
```

Rule: no source file exceeds ~500 lines; no module mixes ingress, orchestration,
and persistence.

## 4. Tooling and quality bar

- Bun ≥ 1.3, TypeScript 7.0.x (`tsc` for typecheck; no build step — Bun runs TS).
- `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`.
- Zod v4 for validation **at boundaries only** (webhook bodies, OAuth responses,
  Conductor/Linear API responses, routing markers, env config). Domain code never
  hand-walks unknown JSON.
- Biome for lint + format; zero diagnostics.
- No `any`, no non-null assertions, no `as` type assertions (schema-parse instead).
- Exhaustive `switch` over unions/enums with `never` default checks.
- All imports at top of file; no inline/dynamic imports.
- Every public function of db/, domain/, outbox/, routing/, prompt/ has unit tests;
  end-to-end scenarios use local HTTP doubles like the prototype's test suite.
- `bun run typecheck && bun test && bun run lint` must be green at every commit.

## 5. Data model (SQLite via `bun:sqlite`, WAL)

Versioned migrations (numbered SQL files applied in a `migrations` table) — no
ad-hoc `ALTER TABLE` laundry lists.

```
installations         # one row per Linear workspace install
  organization_id PK, organization_name, app_user_id, app_user_name,
  access_token, refresh_token, token_type, scopes, expires_at,
  installed_at, updated_at

runs                  # one row per Linear Agent Session
  (organization_id, agent_session_id) PK
  phase TEXT CHECK IN ('claimed','acknowledged','target_bound','linked',
                       'ready','turn_active','complete','failed','ambiguous')
  owner_linear_user_id, owner_conductor_user_id,
  workspace_id, conductor_session_id, conductor_deep_link,
  issue_identifier, prompt_context,
  create_calls, failure_message,
  cancellation_requested_at, cancellation_sent_at,
  cancellation_completed_at, cancellation_attempts,
  cancellation_next_attempt_at, cancellation_last_error,
  created_at, updated_at

turns                 # one row per prompt (initial + each follow-up)
  id PK, organization_id, agent_session_id,
  message_id UNIQUE,           # preallocated; Conductor message id
  body, baseline_session_index,
  status TEXT CHECK IN ('pending','dispatching','sent','responded','failed'),
  kind, dispatch_started_at, dispatch_not_found_at,
  sent_at, response_activity_id, completed_at, created_at, updated_at

outbox                # one durable row per Linear-visible side effect
  id PK, organization_id, agent_session_id,
  kind TEXT CHECK IN ('thought','external_link','response','error','rejection'),
  external_id UNIQUE,          # preallocated Linear activity id (or link key)
  payload_json, attempts, next_attempt_at, dead_lettered_at,
  reported_at, created_at, updated_at

processed_events      # webhook semantic idempotency
  (organization_id, event_key) PK, outcome, processed_at

webhook_deliveries    # forensic audit of every delivery
  id PK, organization_id, agent_session_id, action, delivery_id, webhook_id,
  raw_sha256, signature, header_timestamp, body_timestamp, received_at,
  signature_valid, timestamp_fresh, outcome, response_status

oauth_states          # single-use CSRF states
  state PK, created_at, consumed_at
```

The `phase` column plus `turns.status` plus `outbox.reported_at` **replace** the
prototype's ~30 nullable flag columns and its fifteen `reserve*/mark*` COALESCE
twins. One generic `ensureOutboxItem` / `markReported` pair; one
`advancePhase(from → to)` guarded transition.

## 6. Invariants (live-proven; must survive the rewrite)

1. **Ack ≤ 5s.** The webhook handler does only: verify, audit, idempotency check,
   claim, enqueue background work, respond.
2. **Claim before slow work.** Insert the run row (phase `claimed`) inside an
   `BEGIN IMMEDIATE` transaction before any external call.
3. **Preallocate external IDs** (Linear activity ids, Conductor message ids) and
   persist them in `outbox`/`turns` before the corresponding network write. A
   turn becomes `dispatching` before its message POST and becomes `sent` only
   after Conductor accepts it.
4. **Ambiguous create window.** If the process dies after `POST /v0/workspaces`
   was attempted (`create_calls > 0`) but before the target was persisted, the run
   becomes `ambiguous` on restart and is **never** retried into a duplicate
   workspace (Conductor has no idempotency key). Ambiguous runs DO produce a
   visible Linear `error` activity telling the owner to start a new session.
5. **Owner binding before any Conductor call.** `created` uses
   `agentSession.creatorId`; `prompted` uses `agentActivity.userId`; both must
   match the run's owner. The routing marker binds organization, agent session,
   workspace, session, Linear owner, and Conductor owner, HMAC-signed
   (SHA-256, ≥32-byte secret, timing-safe compare).
6. **Completion requires transcript evidence.** `idle` alone is not success. A
   turn completes only when a transcript item with `sessionIndex >` the turn's
   persisted baseline is an agent message in its final-answer phase. Parse this
   through a tolerant zod schema; if Conductor's shape drifts, fail loud with a
   descriptive error activity, never hang silently until timeout.
7. **Launch-validity gate.** Claim the `created` run and durably enqueue its
   initial `thought`, then read the current Agent Session with the app token
   before any Conductor workspace or message call. Require matching `appUserId`,
   status `pending` or acknowledged `active`, and null
   `dismissedAt`/`archivedAt`/`endedAt`. Ignored outcomes are durable.
8. **Duplicate delivery is safe.** Webhook retries (same or different delivery id)
   re-enter idempotently: at most one workspace create, one thought, one link, one
   response per turn. A duplicate `created` for an existing incomplete run
   **re-enqueues** its recovery work (audit fix — do not just ack).
9. **Restart recovery.** On boot, resume runs by phase: pending outbox items
   retry, `dispatching` turns reconcile their preallocated id through
   `GET /v0/messages/{messageId}`, `turn_active` turns resume their completion
   monitor, un-provisioned claimed runs resume provisioning, and incomplete
   cancellation requests resume. Only an explicit message 404 permits a
   same-id re-submit; indeterminate reads remain durable for later retry.
   Recovery consumes domain rows, not synthetic webhook events.
10. **Signed-marker recovery before create.** If a fresh database receives a
    `created` for a session that already carries a valid signed `Open in
    Conductor` marker matching the owner, recover that target with zero create
    calls.
11. **Stop is durable and ordered.** Owner Stop records one cancellation request
    in SQLite without remote I/O on the webhook path. Cancellation waits for an
    already-started message POST, calls Conductor's idempotent session-cancel
    endpoint, and reports `Stopped` to Linear only after session status is
    `idle`. Duplicate Stop delivery and process restart do not duplicate the
    cancellation work or Linear activity. If provisioning settles without a
    bound session, Stop completes locally: message dispatch requires that
    binding, so the terminal run has no remote work and cannot send any later.

## 7. Auth and configuration

v1 is explicitly single-owner self-host (the deployer is the only launcher):

Required env (fail fast at startup on ALL of these — including webhook and OAuth
secrets; the prototype's lazy 503 is an audit finding):

```
LINEAR_OAUTH_CLIENT_ID
LINEAR_OAUTH_CLIENT_SECRET
LINEAR_WEBHOOK_SIGNING_SECRET
LINEAR_ORGANIZATION_ID
LINEAR_OWNER_USER_ID
CONDUCTOR_API_KEY
CONDUCTOR_PROJECT_ID          # REQUIRED — no default project id (audit fix)
ROUTING_MARKER_SIGNING_SECRET # ≥ 32 bytes
TOKEN_ENCRYPTION_KEY          # ≥ 32 bytes; encrypts Linear tokens at rest
PUBLIC_BASE_URL               # https:// required outside loopback
```

Optional: `PORT`, `DB_PATH`, poll/timeout tunables, `CONDUCTOR_BRANCH` (test only),
`CONDUCTOR_INITIAL_INSTRUCTION`.

- Validate `CONDUCTOR_API_KEY` via `GET /me` at startup; require `authMethod:
  "api-key"`; store the returned Conductor user id as the owner binding.
- **Token refresh (audit P0):** before every Linear API call, if `expires_at` is
  within 5 minutes, refresh with `refresh_token` and persist the new bundle. On
  refresh failure, dead-letter gracefully with a visible error activity and a
  log line telling the deployer to re-run `/oauth/authorize`.
- Tokens at rest: encrypt `access_token`/`refresh_token` with a dedicated
  `TOKEN_ENCRYPTION_KEY` (required, ≥32 bytes) using AES-256-GCM via WebCrypto.
  Database file also chmod 0600 as defense in depth.
- Never log secrets. `/health` and any CLI output must exclude tokens.

## 8. Behavior fixes required relative to the prototype (audit P0/P1)

1. **No silent drops of owner prompts.** If `prompted` arrives from the owner
   while the run is not ready for a follow-up (phase `claimed`…`turn_active`),
   do NOT durably reject. Persist the prompt as a `pending` turn (queue depth 1;
   a newer owner prompt replaces an unsent queued one) and dispatch it when the
   active turn completes. If the run is `failed`/`ambiguous`, reply with a
   visible error activity.
2. **Visible outcome for rejected `created`.** Unlinked/non-owner creators get a
   Linear activity explaining that the deployment is owner-bound and how to
   deploy their own instance (or, later, link their account).
3. **Outbox dead-lettering.** Retries use exponential backoff with a max attempt
   count; exhausted items are marked `dead_lettered_at`, surfaced in `/health`,
   and logged. No infinite in-process retry loops.
4. **Workspace `sleeping`/unknown statuses** are handled explicitly: `sleeping`
   before first `ready` triggers a wake attempt if the API allows, else a clear
   timeout error message naming the observed status.
5. **`/open` redirect allowlist**: only `conductor://` schemes or hosts on an
   explicit Conductor allowlist (`conductor.build` and subdomains).
6. **Webhook body cap** (256 KB) and JSON parse guard before signature work is
   fine — but verify the HMAC over raw bytes exactly as the prototype does.
7. **No duplicate external links**: idempotent attach guarded by the outbox row,
   and recovery verifies link presence via readback before re-attaching.

## 9. Prompt normalization (`prompt/`)

The prototype forwarded raw `promptContext` (transport markup, sync-thread noise).
v1 must send Conductor a concise, human-quality Markdown prompt:

- Parse the typed fields when present (`issue`, `comment`, `previousComments`,
  `guidance`); fall back to `promptContext` string cleanup.
- Strip XML-ish transport tags, sync-integration boilerplate comments, and user-id
  attributes; keep issue identifier, title, description, guidance, and recent
  comment bodies with authors.
- Prepend a short standing instruction (configurable via
  `CONDUCTOR_INITIAL_INSTRUCTION`; default is a normal "work the task" instruction,
  NOT the prototype's read-only smoke-test text).
- Unit-test with a fixture captured from the live TOM-65 run shape.

## 10. The sideload README (`apps/linear-agent/README.md`)

Written for a stranger with a Conductor account and Linear admin rights. Sections:

1. **What this is** — one paragraph + the delegate→work→respond loop.
2. **Prerequisites** — Conductor account + API key + project id; Linear admin;
   a public HTTPS URL (two recipes: Tailscale Funnel, Cloudflare Tunnel).
3. **Install in ~15 minutes** — numbered: deploy server → create Linear OAuth app
   from `linear-oauth-manifest.template.json` (placeholders only; Agent session
   events; scopes `read,write,app:assignable,app:mentionable`; Public off) →
   set env → visit `/oauth/authorize` (admin, `actor=app`) → delegate a test
   issue.
4. **Configuration reference** — the env table.
5. **Security model** — what is stored, encryption at rest, owner binding,
   what the routing marker does.
6. **Troubleshooting** — webhook 401s, "unresponsive session", Conductor setup
   script failures, token refresh failures.
7. **Uninstall** — revoke the OAuth app, delete the DB.

No personal hostnames, org ids, project ids, or user ids anywhere in the repo
(placeholders like `agent.example.com`). The live-proof evidence stays in the
private research notes, not this repo.

## 11. Definition of done

- `bun run typecheck`, `bun test`, `bun run lint` green from a fresh clone.
- All prototype behavioral scenarios ported and passing (created happy path,
  dismissed/stale created ignored, marker recovery with zero creates, duplicate
  delivery, owner follow-up, cross-user rejection, workspace error writeback,
  session error writeback, timeout, restart recovery), plus new regression tests
  for every §8 fix.
- README installable by a stranger; manifest template has placeholders only.
- No file > ~500 lines; no secrets or personal identifiers in the tree.
