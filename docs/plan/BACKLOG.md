# Backlog

Work for the factory to do on this repository. Each entry is written so that it can be pasted into the room as `/work <title>` with the rest as the body. Remove an entry when its work item merges.

## Bugs

### A merge conflict can never be resolved

- **Found by:** `e2e/factory.test.ts`, "a merge conflict can be resolved and the item merged" (marked `todo`).
- **Sequence:** an item's branch conflicts with the target. The owner answers `merge`. The daemon's rebase conflicts, the daemon aborts it, and the item returns to the implement stage with the conflicting files as feedback. The worker edits, and the daemon commits the edit on top of the branch. The owner answers `merge` again.
- **Observed:** the rebase replays the first, conflicting commit before it reaches the worker's fix, so it conflicts again. Nothing the worker changes can clear it. The item loops until the attempt limit blocks it.
- **Expected:** after a conflict, the worker can produce a branch that rebases cleanly, and the item merges.
- **Where to look:** `packages/engine/src/task.ts` (the `integrate` phase), `packages/daemon/src/runtime/effects.ts` (`rebase`), `packages/wt/src/index.ts` (`rebase`), and ADR 0023 (an approval covers one change, which a resolved conflict changes).
- **Done when:** the `todo` marker is removed from that test and `npm run e2e` passes. A change to how conflicts are handed to the worker needs a new ADR.

## Cleanup

### The config directory rule is written in four places

`@sf/agents`, the daemon's runtime context, the daemon's `main.ts`, and the CLI each work out where the user config directory is. Export one function from `@sf/definition` and use it in all four. Done when `grep -rn '.config/software-factories' packages/*/src` finds one place.

### `createHcDriver` cannot be given an environment

It spawns `hc connect` with the process environment, so a caller cannot choose the hc session per driver. Accept an optional `env` and pass it from `createContext`'s `options.env`.

## Not built yet

- **Foreman (WP-13):** plain text in the room is understood by a model. Needs a model credential for the daemon.
- **Benchmarks (WP-14):** `sf bench <suite>` compares models and configurations on pinned tasks.

## Not verified yet

These need the owner present, a real Claude session, or a change outside the repository.

- The end-to-end suite was last run by its author, not rerun before merge.
- A live run with real Claude Code workers has not happened. `docs/plan/DEMO.md` is the script.
- R7: a daemon started by launchd can reach hc, sign commits, and read the Keychain. Steps are in the WP-10 report.
- R10: where Claude Code records folder trust when an account sets `CLAUDE_CONFIG_DIR`.
- R11: whether `hc keys` accepts digit and letter keys, and whether Claude Code's prompt takes `1`.
- R12: whether `${NAME}` is replaced in a file given by `--mcp-config`.
- Whether the `Bash(sf *)` deny rule leaves the absolute `<state>/bin/sf report` command allowed in a live session.
- The repository owner `SocialSystemsLabs` in `.factory/factory.yaml` is an assumption; there is no remote.
