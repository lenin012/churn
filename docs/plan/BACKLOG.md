# Backlog

The design is in [ADR 0025](../adr/0025-no-daemon-tables-events-herdr-app.md) and [ADR 0026](../adr/0026-the-foreman-is-pi-run-per-event.md). Each slice must be used on real work before the next one starts. Remove an entry when it is done.

## Slices

1. **The foreman and intake.** pi runs the foreman on each event with our extension. A dialog in herdr-app takes a work order and a reply to a blocked one.
2. **Sign-off and merge.** A work order whose proofs hold for its head commit merges without the owner. The reviewer runs on agy.
3. **A queue for a free worker.** A work order that finds every worker busy waits and starts when one ends, instead of being blocked.

## Known gaps

- **A commit can wait for ever on a signing prompt.** When the GPG passphrase is not cached, the commit in the wrapper waits for a dialog on the owner's screen. Nothing limits that wait, and the terminal stays live, so reconcile leaves it. Put a time limit on the commit in the wt driver.
- **Checks run the worker's code with the owner's environment.** A check is `sh -c` in the worktree, outside the worker's permission rules.
- **Git's own hooks run at the wrapper's commit.** `wt step commit --no-hooks` skips only wt's hooks. If `core.hooksPath` points into the worktree, the worker can edit what runs.
- **Two repositories with the same factory id and order slug collide** on `order_id` and on `<state>/orders/<slug>`.
- **A check that edits tracked files** changes the tree for the checks after it, while their proofs name the commit.
- **`sf.sqlite` of another program** fails at open with `table tasks already exists`. Say what the file is instead.

## Cleanup

- `createHcDriver` spawns `hc connect` with the process environment, so a caller cannot choose the hc session per driver. Accept an optional `env`. Until then, a roster read under another `HC_SESSION` than the wrappers' marks live attempts `lost`.
- `packages/journal` is now three small functions. Fold it into `packages/sf`.
- `UserConfig.foremanModel` and `port` in `packages/contracts` belong to the removed daemon.

## Not verified yet

- Nobody has seen the roster mod drawn in herdr-app.
- Whether hc can show a real agent as stopped while it is only between two tool calls. Three live runs ended correctly.
- A worker that ends its turn while a background command still runs is ended after 5 seconds.
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
- pi with a real model error, a used-up allowance, or an expired sign-in. Only a fake model's error was tried.
- The foreman on any model but Gemini Flash-Lite, and on prompts harder than the spike's.
- R10: where Claude Code records folder trust when an account sets `CLAUDE_CONFIG_DIR`.
- R12: whether `${NAME}` is replaced in a file given by `--mcp-config`.
- The repository owner `SocialSystemsLabs` in `.factory/factory.yaml` is an assumption; there is no remote.
