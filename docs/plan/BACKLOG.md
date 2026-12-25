# Backlog

The design is in [ADR 0025](../adr/0025-no-daemon-tables-events-herdr-app.md) and [ADR 0026](../adr/0026-the-foreman-is-pi-run-per-event.md). Each slice must be used on real work before the next one starts. Remove an entry when it is done.

## Slices

1. **Sign-off and merge.** A work order whose proofs hold for its head commit merges without the owner. The reviewer runs on agy.
2. **A queue for a free worker.** A work order that finds every worker busy waits and starts when one ends, instead of being blocked.

## Known gaps

- **A squash merge leaves no proved commit on main.** `wt merge` squashes a branch of several commits into one new commit with a default subject. The proofs name the commits it replaced. Sign-off must merge without a squash, or run the checks on the result.
- **Checks run the worker's code with the owner's environment.** A check is `sh -c` in the worktree, outside the worker's permission rules.
- **Git's own hooks run at the wrapper's commit.** `wt step commit --no-hooks` skips only wt's hooks. If `core.hooksPath` points into the worktree, the worker can edit what runs.
- **Two repositories with the same factory id and order slug collide** on `order_id` and on `<state>/orders/<slug>`.
- **A check that edits tracked files** changes the tree for the checks after it, while their proofs name the commit.
- **The owner hears of a blocked order only while the roster is open.** The roster is an overlay, so nothing runs after it closes.
- **A foreman decision takes 5 to 34 seconds** on `gemini-4-neon` at pi's default thinking level. The role file sets no `effort`.

## Cleanup

- `createHcDriver` spawns `hc connect` with the process environment, so a caller cannot choose the hc session per driver. Accept an optional `env`. Until then, a roster read under another `HC_SESSION` than the wrappers' marks live attempts `lost`.
- `packages/journal` is now three small functions. Fold it into `packages/sf`.
- `UserConfig.foremanModel` and `port` in `packages/contracts` belong to the removed daemon.

## Not verified yet

- Nobody has seen the roster or the intake dialog drawn in herdr-app, or handed in a work order from it.
- The foreman with the real model on a failed check, on a task out of attempts, on a worker's question, and on a reply to a blocked order. Two real work orders ran with no failure.
- A real signed commit through the commit's time limit, which runs the commit in its own process group.
- Whether hc can show a real agent as stopped while it is only between two tool calls. Seven attempts ended correctly.
- A worker that ends its turn while a background command still runs is ended after 5 seconds.
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
- pi with a real model error, a used-up allowance, or an expired sign-in. Only a fake model's error was tried.
- A second repository with its own factory.
- R10: where Claude Code records folder trust when an account sets `CLAUDE_CONFIG_DIR`.
- R12: whether `${NAME}` is replaced in a file given by `--mcp-config`.
- The repository owner `SocialSystemsLabs` in `.factory/factory.yaml` is an assumption; there is no remote.
