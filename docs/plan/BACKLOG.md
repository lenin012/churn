# Backlog

The design is in ADRs [0025](../adr/0025-no-daemon-tables-events-herdr-app.md) to [0030](../adr/0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md). Each slice must be used on real work before the next one starts. Remove an entry when it is done.

## Slices

1. **The factory writes each work order's record to memory** (ADR 0029): the goal, each attempt's report, failed checks, refused calls, and the owner's replies, as one page for each order. Until then the memory holds session records only, which name prompts and tools, not what was learned.
2. **A reviewer.** A second model family reads the change and returns one checked verdict; agy is the candidate (ADR 0026). Until then the checks are the only sign-off of a merge under `merge.policy: auto` (ADR 0030).
3. **A queue for a free worker.** A work order that finds every worker busy waits and starts when one ends, instead of being blocked.
4. **Other sources of work.** A backlog file in the repository, then GitHub issues.
5. **The push is the owner's gate.** `sf push <repo>` is the only command that pushes, and the roster shows how many commits the target is ahead of the remote and which work orders they are. It needs a remote first.
6. **Work and personal profiles.** One machine holds both, and the factories share one memory server, one state directory and the model sign-ins. The owner deferred the design until the foundation is in use. Until then no work repository gets a factory or a memory marker.

## Known gaps

- **An order whose tasks name no check merges with no proof.**
- **A reply sent while a merge runs is lost** if the merge succeeds: the wake settles the event without asking the model.
- **A merge can test against an old install.** If the target changed dependencies since the worker ran `npm ci`, the rebased branch is checked with the old `node_modules`.
- **Checks run the worker's code with the owner's environment.** A check is `sh -c` in the worktree, outside the worker's permission rules.
- **Git's own hooks run at the wrapper's commit.** `wt step commit --no-hooks` skips only wt's hooks. If `core.hooksPath` points into the worktree, the worker can edit what runs.
- **Two repositories with the same factory id and order slug collide** on `order_id`.
- **A check that edits tracked files** changes the tree for the checks after it, while their proofs name the commit.
- **The owner hears of a blocked order only while the roster is open.** The roster is an overlay, so nothing runs after it closes.
- **A merge that dies while it waits in line is not started again**, for example at a reboot. Its decision is settled and no event is left. The owner gives the command.
- **A failed merge finds every worker busy.** The foreman's attempt is refused and it blocks the order. A queue for a free worker (slice 3) removes this.
- **An implementer cannot delete a file**, so it cannot resolve a conflict between a change and a deletion by deleting.
- **A line of exactly `=======` that a resolution adds to a conflicted file counts as a leftover marker.** A Markdown heading underlined that way fails the attempt.
- **The roster marks an order "Merging" until it is `merged` or `blocked`.** After a `merge_failed` event the order is `open`, so the mark stays until the roster is opened again. The mods of the `factory-carbon` layout are not in this repository.
- **A signing key that asks for a passphrase or a touch** stops a merge or an attempt's start at the 2 minute limit.
- **A merge can be asked for twice.** An order stays `mergeable` while its merge runs, and a reopened roster forgets that it asked, so it shows Merge again. The second run waits for the first and then does nothing.
- **The roster shows nothing while the foreman decides what follows an ended task.** Only an order with no tasks says "The foreman is deciding".
- **The checks run twice for each implementer attempt.** The role file tells the worker to run them, and the wrapper runs them again for the proof: 6 test runs and 5 typechecks for a README change. A fix is proposed and not decided: one `sf check` command for workers, a result reused while the files are unchanged, and checks that name the paths they cover.
- **A foreman decision takes 5 to 34 seconds** on `gemini-4-neon` at pi's default thinking level. The role file sets no `effort`.

## Cleanup

- `packages/journal` is now three small functions. Fold it into `packages/sf`.
- The layout the owner uses, `factory-carbon`, is installed in herdr-app and is not in this repository. Its files, and the `factory-opus` design, sit uncommitted in the worktrees of `design/layout-carbon` and `design/layout-opus`.

## Not verified yet

- A real work order with the memory wired (ADR 0029). One session on the rendered role files was captured by a test server and could call `memory_recent`.
- A worker when `ai-memory` is not on the path, or when the server is down for a whole attempt. A hook with the server down returned in 0.06 seconds in a test.
- The Reply button. The owner has handed in an order from the dialog and merged one from the roster.
- The dialog opening the roster after "Hand in", with the roster open and with it closed.
- The foreman with the real model on a failed check, on a task out of attempts, on a worker's question, and on a reply to a blocked order. Four real work orders ran with no failure.
- A real merge that conflicts, and a real worker resolving a conflict commit (ADR 0030). Only stub workers have. One real merge rebased onto a moved target, ran both checks again, and landed.
- Two real work orders of one repository merging at the same time.
- A foreman's merge stopped by a protected path, and the owner's merge of that blocked order from the roster.
- The foreman's `merge` tool with the real model, under `merge.policy: auto`, and the foreman with the real model on a `merge_failed` event.
- Whether hc can show a real agent as stopped while it is only between two tool calls. Eight attempts ended correctly.
- A worker that ends its turn while a background command still runs is ended after 5 seconds.
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
- pi with a real model error, a used-up allowance, or an expired sign-in. Only a fake model's error was tried.
- A second repository with its own factory.
- R10: where Claude Code records folder trust when an account sets `CLAUDE_CONFIG_DIR`.
- R12: whether `${NAME}` is replaced in a file given by `--mcp-config`.
- The repository owner `SocialSystemsLabs` in `.factory/factory.yaml` is an assumption; there is no remote.
