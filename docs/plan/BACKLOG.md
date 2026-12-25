# Backlog

The design is in [ADR 0025](../adr/0025-no-daemon-tables-events-herdr-app.md). Each slice must be used on real work before the next one starts. Remove an entry when it is done.

## Slices

1. **Launch and roster.** A role starts from its file on a task, in a worktree, with its limits enforced. A herdr-app mod shows what runs in which repository.
2. **Tables and proofs.** Work orders, tasks, attempts, and proofs are stored in SQLite. The wrapper runs the task's checks when the worker exits and records a proof for the commit.
3. **Sign-off and merge.** A work order whose proofs hold for its head commit merges without the owner.
4. **Intake and the queue.** A dialog in herdr-app takes a work order. A plan task splits it into tasks. The dispatcher starts the next one when a worker exits.

## Cleanup

- `createHcDriver` spawns `hc connect` with the process environment, so a caller cannot choose the hc session per driver. Accept an optional `env`.

## Not verified yet

- No real Claude Code worker has been started by this system. Slice 1 is the first.
- R10: where Claude Code records folder trust when an account sets `CLAUDE_CONFIG_DIR`.
- R12: whether `${NAME}` is replaced in a file given by `--mcp-config`.
- The repository owner `SocialSystemsLabs` in `.factory/factory.yaml` is an assumption; there is no remote.
