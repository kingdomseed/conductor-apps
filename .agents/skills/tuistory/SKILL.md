---
name: tuistory
description: Automate terminal TUIs via tuistory (virtual PTY with snapshot/wait/type/press commands). Use for CLI regression checks, Ink/React terminal apps, and deterministic TUI demos. Prefer raw tuistory when tctl is unavailable.
---

# Tuistory

Launch a target command in a virtual PTY with a CLI for typing, pressing keys, waiting, snapshotting, and recording.

## When to use

- Routine TUI automation and regression checks
- Deterministic `wait` / `wait-idle` against the virtual screen buffer
- Text snapshots of exactly what the user would see
- Any scenario where you do **not** need to prove real terminal keyboard encoding

If you need to prove what Ghostty or Kitty actually emits for a given keystroke, use **true-input** instead.

## Prerequisites

```bash
npm install -g tuistory    # or: bun add -g tuistory
```

Optional: `tmux` (scrollback flows), `asciinema` (recordings), `agg` (`.cast` to `.gif`).

## Core pattern (raw tuistory)

Works in any harness — no orchestration layer required:

```bash
tuistory launch "my-cli-app" -s demo --cols 120 --rows 36
tuistory -s demo wait ">" --timeout 15000
tuistory -s demo type "hello"
tuistory -s demo press enter
tuistory -s demo snapshot --trim
tuistory -s demo close
```

For Node.js terminal apps (Ink/chalk), set color env vars before launch:

```bash
FORCE_COLOR=3 COLORTERM=truecolor tuistory launch "my-cli-app" -s demo --cols 120 --rows 36
```

The virtual PTY doesn't advertise color support, so Node.js apps suppress escape codes without these.

## Command reference

| Command | Purpose |
|---|---|
| `launch <cmd> -s <name>` | Start a tuistory session |
| `type <text>` | Send literal text |
| `press <key> [keys...]` | Send key chord (e.g., `press shift enter`) |
| `wait <pattern>` | Block until text or `/regex/` appears |
| `wait-idle` | Block until output stabilizes |
| `snapshot [--trim]` | Print cleaned text (`--trim` strips trailing blanks) |
| `close` | Tear down session |

Launch options: `--cols <n>`, `--rows <n>`.

## Recording (requires tctl)

Raw `tuistory` cannot record. If `tctl` is on PATH (optional orchestration layer), pass `--record` at launch — `tctl` wraps `asciinema rec` around the PTY:

```bash
TCTL=tctl   # must be on PATH

$TCTL launch "my-cli-app" -s demo --backend tuistory \
  --cwd /path/to/worktree \
  --cols 120 --rows 36 --record /tmp/demo.cast \
  --env FORCE_COLOR=3 --env COLORTERM=truecolor
# ... interact via $TCTL -s demo ...
$TCTL -s demo close    # finalizes the .cast
```

Before/after comparison — launch two sessions against different directories:

```bash
$TCTL launch "my-cli-app" -s before --backend tuistory \
  --cwd /path/to/baseline \
  --cols 120 --rows 36 --record /tmp/before.cast \
  --env FORCE_COLOR=3 --env COLORTERM=truecolor

$TCTL launch "my-cli-app" -s after --backend tuistory \
  --cwd /path/to/candidate \
  --cols 120 --rows 36 --record /tmp/after.cast \
  --env FORCE_COLOR=3 --env COLORTERM=truecolor
```

Playback: `asciinema play /tmp/demo.cast`

## tmux (scrollback flows only)

Only needed when the demo requires terminal-emulator scrollback and the app uses the standard buffer (not alternate screen). True-input sessions rarely need tmux because the real terminal owns native scrollback.

Use `--tmux` at launch. `tctl` wraps the command in tmux, starts tmux with `TERM=xterm-256color`, and preconfigures `default-terminal=tmux-256color`, `terminal-features=...,xterm-256color:RGB`, `terminal-overrides=...,xterm-256color:Tc` (fallback for tmux < 3.2), `COLORTERM=truecolor` (via `set-environment`), `escape-time=50`, and `mode-keys=vi`.

Copy-mode: `ctrl-b [` to enter, `g g` top, `shift-g` bottom, `ctrl-u`/`ctrl-d` half-page, `/` search, `q` to exit (not `esc`).

Launch with tmux (requires tctl):

```bash
$TCTL launch "my-cli-app" -s demo --backend tuistory --tmux \
  --cwd /path/to/worktree \
  --cols 120 --rows 36 --record /tmp/demo.cast \
  --env FORCE_COLOR=3 --env COLORTERM=truecolor
```

When recording includes tmux redraws, asciinema must wrap tmux, not the reverse.

## Known dead ends

- **Raw `asciinema rec`**: Do not call `asciinema rec` directly. `tctl --record` wraps `asciinema rec` around the PTY so that tuistory-relay still owns the session and interactive TUIs (Ink/React) receive stdin correctly. Calling `asciinema rec` manually bypasses this wiring — stdin forwarding breaks, typed keys echo on the outer PTY instead of reaching the child, and tuistory commands (`wait`, `snapshot`, `close`) cannot find the session.
- **Raw `tuistory launch` with tctl flags**: `tuistory` has no `--record`, `--backend`, `--cwd`, or `--env` flags. Passing them crashes `tuistory-relay`. Use `tctl` only when you need recording, tmux, or env injection.

## Recovery

```bash
tuistory -s demo press esc         # bail out of a stuck dialog
tuistory -s demo snapshot --trim   # check visible state
tuistory -s demo close             # hard reset
```
