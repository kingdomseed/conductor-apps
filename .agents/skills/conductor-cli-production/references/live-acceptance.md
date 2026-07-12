# Hosted API Live Acceptance

Live acceptance is a post-shipcheck test of the exact compiled artifact. It talks only to
the configured hosted API. It must never probe or invoke a local Conductor installation.

## Preconditions

- Offline shipcheck passed for the same commit and artifact hash.
- `CONDUCTOR_API_KEY` is injected in the process environment and is never printed or
  persisted.
- The API base URL is HTTPS and explicitly identifies the intended hosted environment.
- The repository remote is suitable for a disposable cloud workspace.

## Scenario

1. Verify identity and list projects.
2. Create a uniquely named disposable workspace from this repository remote.
3. Wait for readiness; get and rename it; list its sessions.
4. Send a benign, non-editing prompt and wait for correlated final-answer evidence.
5. Exercise session create/get/rename/status/cancel, message get/list/after, and read-only
   transcript SQL.
6. Archive the disposable workspace from an unconditional cleanup path.

Cleanup failure is a failing result and must print the unique disposable workspace name
for manual recovery. Never print its raw identifier. Cleanup failure must not weaken or
overwrite the original failure.

Persist only operation names, status classes, durations, artifact hashes, and keyed or
salted identifier hashes. Never persist the API key, identity fields, repository
credentials, environment values, raw prompt, raw transcript, or raw API bodies.
