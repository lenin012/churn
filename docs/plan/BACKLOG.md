# Backlog

The design is in ADRs [0025](../adr/0025-no-daemon-tables-events-herdr-app.md) to [0029](../adr/0029-workers-get-project-memory-through-hooks.md). Each slice must be used on real work before the next one starts. Remove an entry when it is done.

## Slices

1. **The factory writes each work order's record to memory** (ADR 0029): the goal, each attempt's report, failed checks, refused calls, and the owner's replies, as one page for each order. Until then the memory holds session records only, which name prompts and tools, not what was learned.
2. **A reviewer.** A second model family reads the change and returns one checked verdict; agy is the candidate (ADR 0026). `merge.policy: auto` must wait for it where a factory lists a review stage.
3. **A queue for a free worker.** A work order that finds every worker busy waits and starts when one ends, instead of being blocked.
4. **Other sources of work.** A backlog file in the repository, then GitHub issues.
5. **Work and personal profiles.** One machine holds both, and the factories share one memory server, one state directory and the model sign-ins. The owner deferred the design until the foundation is in use. Until then no work repository gets a factory or a memory marker.

## Known gaps

- **The merge does not enforce `x-sf.protectedPaths`.** Under `merge.policy: auto`, nothing stops a change to `.factory/` from landing.
- **An order whose tasks name no check merges with no proof.**
- **The rebase in a merge signs commits with no time limit.** A waiting passphrase prompt holds the order's lock. Only the wrapper's commit has a limit.
- **A reply sent while a merge runs is lost** if the merge succeeds: the wake settles the event without asking the model.
- **A merge can test against an old install.** If the target changed dependencies since the worker ran `npm ci`, the rebased branch is checked with the old `node_modules`.
- **Checks run the worker's code with the owner's environment.** A check is `sh -c` in the worktree, outside the worker's permission rules.
- **Git's own hooks run at the wrapper's commit.** `wt step commit --no-hooks` skips only wt's hooks. If `core.hooksPath` points into the worktree, the worker can edit what runs.
- **Two repositories with the same factory id and order slug collide** on `order_id`.
- **A check that edits tracked files** changes the tree for the checks after it, while their proofs name the commit.
- **The owner hears of a blocked order only while the roster is open.** The roster is an overlay, so nothing runs after it closes.
- **A merge can be asked for twice.** An order stays `mergeable` while its merge runs, and a reopened roster forgets that it asked, so it shows Merge again. The second run waits for the first and then does nothing.
- **The roster shows nothing while the foreman decides what follows an ended task.** Only an order with no tasks says "The foreman is deciding".
- **The checks run twice for each implementer attempt.** The role file tells the worker to run them, and the wrapper runs them again for the proof: 6 test runs and 5 typechecks for a README change. A fix is proposed and not decided: one `sf check` command for workers, a result reused while the files are unchanged, and checks that name the paths they cover.
- **A foreman decision takes 5 to 34 seconds** on `gemini-4-neon` at pi's default thinking level. The role file sets no `effort`.

## Cleanup

- `createHcDriver` spawns `hc connect` with the process environment, so a caller cannot choose the hc session per driver. Accept an optional `env`. Until then, a roster read under another `HC_SESSION` than the wrappers' marks live attempts `lost`.
- `packages/journal` is now three small functions. Fold it into `packages/sf`.
- The layout the owner uses, `factory-carbon`, is installed in herdr-app and is not in this repository. Its files, and the `factory-opus` design, sit uncommitted in the worktrees of `design/layout-carbon` and `design/layout-opus`.

## Not verified yet

- A real work order with the memory wired (ADR 0029). One session on the rendered role files was captured by a test server and could call `memory_recent`.
- A worker when `ai-memory` is not on the path, or when the server is down for a whole attempt. A hook with the server down returned in 0.06 seconds in a test.
- The Reply button. The owner has handed in an order from the dialog and merged one from the roster.
- The dialog opening the roster after "Hand in", with the roster open and with it closed.
- The foreman with the real model on a failed check, on a task out of attempts, on a worker's question, and on a reply to a blocked order. Four real work orders ran with no failure.
- A real merge that conflicts. One real merge rebased onto a moved target, ran both checks again, and landed.
- The foreman's `merge` tool with the real model, under `merge.policy: auto`.
- Whether hc can show a real agent as stopped while it is only between two tool calls. Eight attempts ended correctly.
- A worker that ends its turn while a background command still runs is ended after 5 seconds.
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
- pi with a real model error, a used-up allowance, or an expired sign-in. Only a fake model's error was tried.
- A second repository with its own factory.
- R10: where Claude Code records folder trust when an account sets `CLAUDE_CONFIG_DIR`.
- R12: whether `${NAME}` is replaced in a file given by `--mcp-config`.
- The repository owner `SocialSystemsLabs` in `.factory/factory.yaml` is an assumption; there is no remote.
