# Full Linear-to-Conductor Product Experience

## Product decision

Build **Conductor for Linear** as one complete end-to-end experience: delegate from a Linear Agent Session, authorize participants, observe safe progress, queue follow-ups without loss, stop and resume, create a verified pull request, and handle review from Linear Diffs through GitHub synchronization.

The GitHub-synchronized Diffs bridge keeps the reviewer in Linear and routes exact GitHub review context to the original Conductor run. Do not call it native custom-agent Diff attachment.

The custom Agent Session appearing inside the Diff sidebar and causal active-turn steering remain required product outcomes. Implement them when Linear and Conductor expose public contracts for them. Until then, describe the behavior users actually have: queued continuation, Stop, resume, verified PR handoff, and GitHub-synchronized review.

The plan includes multiplayer authorization, semantic progress, PR artifacts, the GitHub App bridge, PostgreSQL, distributed workers, hosted installation, and the complete recovery model. The build sequence orders the work.

## Public contract boundaries

| Product behavior | Current contract | Build and claim rule |
|---|---|---|
| Linear delegation, prompts, signals, activities, repository suggestions, and PR `externalUrls` | Documented public Linear Agent APIs | Build directly. Add the verified PR URL with `addedExternalUrls` without replacing the Conductor deep link. |
| Review from Linear Diffs | Linear documents bidirectional GitHub comment and review synchronization | Build the GitHub App bridge as the review path. Call it **Linear Diffs with GitHub-synchronized Conductor review**. |
| Custom Agent Session inside the Diff Agent sidebar | PR URL features are documented in future tense; the Agent Session/PR association is Internal | Do not claim it. Add direct Diff-sidebar prompting only after Linear documents the custom-agent contract and the live journey passes. |
| Queued continuation | Conductor message creation returns `queued` or `sent` | Treat the receipt as admission only. Confirm delivery from transcript/message reads and keep the authoritative FIFO in this service. |
| Active-turn steering | No public Conductor steer operation | Do not claim it or emulate it with cancel. Ordinary follow-ups queue for the next turn. |
| Stop and resume | Conductor documents session cancel, async idle confirmation, and dropped undelivered messages | Use cancel for Stop, reconcile the active message after idle, terminate locally queued turns visibly, and resume only from an explicit new prompt. |
| Semantic progress | Incremental transcript polling exists; provider content is untyped | Build provider-specific allowlists. Quarantine unknown state-bearing envelopes and never expose raw reasoning or raw provider payloads. |
| Participant identity | `/me` and user API keys exist; public delegated identity and shared-session ACL APIs do not | Attribute people in Linear/GitHub and the product audit log. Conductor records the installation execution identity until delegated identity exists. |

Startup and deployment checks validate the live operations and response shapes the service uses. The installation health page reports the last successful compatibility check. User-facing copy names the specific unavailable or delayed action.

## Product flow

### Install and connect

- A source install uses the supplied Linear OAuth manifest template and GitHub App manifest to create customer-owned apps branded **Conductor**. It configures the existing `/webhook` Linear endpoint, the new `/webhooks/github` endpoint, callback URLs, and signing secrets.
- The hosted service uses centrally managed Conductor Linear and GitHub apps with the same scopes and product behavior.
- An administrator selects Linear teams and GitHub repositories, supplies the installation Conductor execution key, and binds each valid team/repository pair to a Conductor project.
- Health verifies Linear delivery, team assignability, GitHub installation and repository access, Conductor identity, project access, callback reachability, and recent successful deliveries.

### Authorize participants

- Assignment, mention, and Agent Session prompts enter through signed Linear webhooks.
- If the initiating user is not connected, emit a targeted auth elicitation with a one-time link. Verify the user key through `/me`, confirm that it belongs to the expected Conductor organization and can read the bound project, encrypt it, and resume the original prompt in the same Agent Session.
- Retain the encrypted user key for authorization rechecks. Revalidate on the first action after 24 hours and whenever a read performed with that user key returns `401` or `403`; mark the connection `needs_reconnect` when validation fails. Never use one participant’s key to execute another participant’s turn.
- The installation execution key creates workspaces and sends session messages. Human authorship is preserved in Linear activities, GitHub review identity, turns, and audit records. Conductor itself sees the installation execution identity until it exposes delegated authorship.
- Review instructions require a requested reviewer or a GitHub identity with `triage`, `write`, `maintain`, or `admin` repository permission. Record the GitHub actor separately from any linked Linear identity.

### Delegate, observe, collaborate, Stop, and resume

- Persist the run and initial turn before any remote side effect, then acknowledge in Linear within ten seconds.
- Resolve repositories across all Conductor project pages. Apply Linear repository suggestions and confidence; emit a `select` elicitation when more than one valid binding remains.
- Finish routing before reserving workspace creation. Record the attempt immediately before the POST. Preserve the existing `ambiguous` containment state for the post-POST/pre-persist crash window.
- Poll transcripts incrementally with the exclusive `after` cursor while the session works. Convert validated events into bounded `thought`, `action`, `elicitation`, `response`, and `error` activities.
- Store every accepted prompt with a monotonic sequence. Dispatch at most one Conductor message at a time.
- When a prompt queues behind active work, create a deterministic non-ephemeral `thought` activity: `Queued for the next turn (position N).` When dispatch begins, emit an `action` activity: `Starting queued request.` The prompt activity remains the conversation record; the status activities describe disposition.
- Stop persists a cancellation boundary before calling Conductor. In the same transaction, mark locally queued turns `cancelled` and record their sequence IDs. After Conductor reaches idle, scan the transcript from the active turn’s baseline for its preallocated message ID: mark it `delivered_then_cancelled` if delivery is present, otherwise `cancelled_before_delivery`. Emit one response summarizing the active outcome and number of queued turns cancelled.
- Resume creates a new turn in the same Linear Agent Session, Conductor workspace, and Conductor session. Cancelled prompts are not replayed unless a user submits them again.

### Register and verify the pull request

- Create a short-lived, single-use registration capability scoped to the run and repository. Inject its URL through the workspace-create `env` field as `CONDUCTOR_PR_REGISTRATION_URL`; the prompt names the variable but never contains its value. Redact the variable and value from logs, transcript projections, errors, and operator output.
- After creating the PR, the agent posts its canonical URL and head SHA to the registration endpoint. Expire the capability after first successful use or two hours, whichever comes first.
- The signed GitHub `pull_request` webhook remains an independent artifact source and recovery path. The internal registration operation and webhook handler both use the same verifier before writing state.
- Verify the GitHub installation, repository ID, PR number, base/head refs, head SHA, author, creation time, issue link, and active run binding before persisting the artifact. Conflicting registrations move the run to `ambiguous` and require an elicitation.
- Every repository-bound coding run expects either a verified PR or an explicit final result explaining that no code change was required. If neither exists when the turn completes, show `Waiting for a verified pull request` and ask the user to select or paste the PR URL. Verify that URL through GitHub before continuing. Never infer the association from prose alone.
- Add the canonical URL through `agentSessionUpdate.addedExternalUrls` while retaining the Conductor deep link. GitHub remains authoritative for PR state, checks, mergeability, commits, and review threads.

### Review from Linear Diffs

- The issue Agent Session is canonical for delegation, general conversation, progress, queue disposition, Stop, resume, and final summaries.
- GitHub review threads are canonical for file/line review discussion; Linear Diffs displays and synchronizes those threads. Do not duplicate the full review conversation into Agent activities. Emit a concise activity linking to the review thread when work starts and a result summary when the change is pushed.
- The GitHub App ingests `pull_request_review_comment`, `pull_request_review`, `pull_request_review_thread`, and `issue_comment` as possible review inputs. It ingests `pull_request`, `check_run`, and `check_suite` only for artifact lifecycle and reconciliation.
- Normalize repository/PR IDs, delivery ID, author, review state, root/thread IDs, path, line, side, diff hunk, original SHA, current head SHA, and canonical URL.
- Debounce create/edit events for five seconds by provider comment ID. Before dispatch, retain only the latest body in that window. An edit after dispatch becomes a new correction turn linked to the original comment and prior turn.
- Route actionable comments and change requests to the original run as FIFO turns. Approval without an instruction updates lifecycle state but does not start code work.
- Push changes to the existing branch and PR. Reply through the GitHub App to the originating thread so Linear Diffs receives the response. Reconcile head SHA, checks, mergeability, requested-change state, and unresolved/outdated threads before reporting review-ready.
- When Linear publishes the custom-agent Diff contract, direct Diff-sidebar prompts become a second ingress to the same durable run. GitHub remains the source for anchored review context unless the public Linear webhook supplies equivalent file, line, thread, author, and SHA fields.

## Build sequence and reuse map

Build these steps in order. Each step leaves the branch testable, and all five remain in scope.

1. **Participant authorization and lossless participation**
   - Keep signed webhook verification, delivery audit, installation OAuth/token refresh, durable runs/turns, deterministic IDs, outbox ordering, cancellation worker, and restart recovery.
   - Replace global owner rejection with `user_connections` and `participants`.
   - Remove deletion-based depth-one queue replacement. Add monotonic FIFO sequence, concrete queue activities, Stop reconciliation, and explicit resume.
   - Fix workspace-create reservation ordering while retaining `ambiguous` containment.

2. **Incremental semantic progress**
   - Keep the current poller’s status and transcript access, but split it into incremental ingestion, provider normalization, safe projection, and completion detection.
   - Add transcript cursors/events and projection records. Codex and Claude receive separate allowlists; unknown state-bearing envelopes quarantine that provider path and create one actionable error.

3. **Verified PR handoff**
   - Extend the typed Conductor workspace-create operation with its documented `env` input.
   - Add the workspace-injected registration capability, GitHub installation data, PR artifact storage, orphan/ambiguity handling, GitHub verification, issue linking, and idempotent `addedExternalUrls`.
   - Keep the existing repository-suggestion adapter, adding pagination, confidence handling, access checks, and ambiguity elicitation.

4. **GitHub-synchronized Diffs review**
   - Add signed GitHub review ingress, author authorization, anchors, edit debounce, FIFO review turns, thread replies, and PR/check/thread reconciliation.
   - Keep the issue Agent Session and review threads as distinct canonical surfaces with linked summaries rather than dual-writing entire conversations.

5. **Hosted installation and multi-worker operation**
   - Keep SQLite as the source-install adapter and implement the same repositories on PostgreSQL.
   - Replace process-local serialization with database claims, leases, and durable worker ownership. Add hosted install/admin flows, secret-manager references, organization isolation, and multi-replica recovery tests.

### State-model evolution

- Preserve current run phases and recovery evidence. Add `awaiting_auth`, `waiting_input`, `stopping`, `stopped`, and `review_ready`; retain `ambiguous`, `complete`, and `failed`.
- Preserve the current turn dispatch states during migration. Add `sequence`, `author`, `source`, `queue_position`, `delivery_confirmed_at`, `cancelled_at`, and `cancellation_outcome` instead of replacing the table wholesale.
- Expose product dispositions as `accepted | queued | dispatching | delivered | completed | cancelled | failed`, mapped from persisted turn state. `RunState` describes the run; `TurnDisposition` describes one prompt. They do not compete for the same decision.
- Perform an explicit source-install migration: backfill the existing owner as the first participant, retain audit/outbox history, update the existing `/webhook` manifest in place, and require the administrator to configure the GitHub App and installation execution identity before enabling review ingress.

## Interfaces and durable data

- HTTP surfaces:
  - `POST /webhook` for existing Linear installations
  - `POST /webhooks/github`
  - `GET|POST /connect/conductor`
  - `POST /runs/{runId}/artifacts/pull-request`, authenticated by the short-lived registration capability
  - `GET /health`
  - `GET /installations/{organizationId}/health`
- Durable additions: `user_connections`, `participants`, `project_bindings`, `transcript_cursors`, `transcript_events`, `activity_projections`, `github_installations`, `pull_request_artifacts`, and `review_inputs`. Existing `installations`, `runs`, `turns`, `outbox`, `processed_events`, and `webhook_deliveries` are extended rather than replaced.
- `TurnSource = linearPrompt | linearSignal | githubReviewComment | githubPullRequestComment | githubReview`.
- `ReviewAnchor` stores thread/root IDs, path, line, side, diff hunk, original SHA, current SHA, and stale/outdated state.
- `PullRequestArtifact` stores GitHub installation/repository IDs, number, URL, base/head refs, head SHA, lifecycle state, originating run, registration source, and verification timestamps.
- Every external operation has a deterministic idempotency identity. GitHub App self-events are ignored. Webhook delivery, semantic input, activity projection, message dispatch, artifact registration, and thread reply use separate keys.

## Acceptance and release evidence

- Participant journey: two Linear users connect independently, act in one run, retain Linear attribution, queue rapid prompts with exact position activities, and cannot cross organizations or projects.
- Cancellation journey: Stop during working, dispatching, and locally queued states; verify the durable boundary, Conductor idle state, transcript-based active-message outcome, visible cancellation count, no automatic replay, and explicit same-session resume.
- Progress journey: Codex and Claude fixtures plus live sessions produce safe activities during work; duplicate pages, delayed events, restart, and unknown state-bearing envelopes do not leak raw payloads or guess completion.
- PR journey: registration capability absence from prompts/transcript projections/logs, expiry, repeat use, GitHub-webhook recovery, conflicting registration, orphan timeout, user-supplied recovery URL, replacement PR, force-push, close, merge, checks, and idempotent external URL attachment.
- Review journey: comment on a specific line in Linear Diffs, observe the synchronized GitHub event, preserve author/thread/path/line/side/SHA, route it to the original Conductor run, update the same PR, reply to the same thread, and reconcile review readiness.
- Hosted journey: run the same product workflow against PostgreSQL with two workers, forced lease loss, webhook reordering, secret rotation, and organization isolation.
- Native Diff sidebar acceptance: when Linear documents the custom-agent contract, verify the custom Agent Session appears in the target Diff and a prompt there reaches the original run.
- Active steering acceptance: when Conductor publishes a steer operation, prove causal influence during controlled active work. Cancel followed by a new message does not pass.
- Require first acknowledgement within ten seconds and normal semantic-progress freshness at p95 under three seconds.
- Run typecheck, lint, unit tests, scenario tests, SQLite source-install acceptance, PostgreSQL multi-worker recovery, live contract checks, and the Linear/Conductor/GitHub journey before hosted release.

Customer-facing product language: **Conductor works from Linear issues through GitHub review in Linear Diffs. Follow-ups sent during active work queue for the next turn.** Operator documentation states the current Linear Agent and Conductor API contract status and records the installation's latest compatibility-check result.
