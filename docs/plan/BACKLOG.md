# Backlog

The design is in [ADR 0025](../adr/0025-no-daemon-tables-events-herdr-app.md) and [ADR 0026](../adr/0026-the-foreman-is-pi-run-per-event.md). Each slice must be used on real work before the next one starts. Remove an entry when it is done.

## Slices

1. **Tables and proofs.** Work orders, tasks, attempts, proofs, events, and decisions are stored in SQLite. When an attempt ends, the wrapper runs the task's checks, records a proof for the commit, and records the event.
2. **The foreman and intake.** pi runs the foreman on each event with our extension. A dialog in herdr-app takes a work order. The roster reads the tables.
3. **Sign-off and merge.** A work order whose proofs hold for its head commit merges without the owner. The reviewer runs on agy.

## Cleanup

- `createHcDriver` spawns `hc connect` with the process environment, so a caller cannot choose the hc session per driver. Accept an optional `env`.
- `packages/journal` is now three small functions. Fold it into `packages/sf` when slice 1 touches it.

## Not verified yet

- Nobody has seen the roster mod drawn in herdr-app.
- Whether hc can show a real agent as stopped while it is only between two tool calls. Two live runs ended correctly.
- A worker that ends its turn while a background command still runs is ended after 5 seconds.
- pi with a real model error, a used-up allowance, or an expired sign-in. Only a fake model's error was tried.
- The foreman on any model but Gemini Flash-Lite, and on prompts harder than the spike's.
- R10: where Claude Code records folder trust when an account sets `CLAUDE_CONFIG_DIR`.
- R12: whether `${NAME}` is replaced in a file given by `--mcp-config`.
- The repository owner `SocialSystemsLabs` in `.factory/factory.yaml` is an assumption; there is no remote.
