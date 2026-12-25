# First live run

The owner runs this with the orchestrator. It starts real Claude Code sessions (Sonnet and Opus) on the `personal` account.

## Before you start

- `.factory/` and `AGENTS.md` are committed on `main`.
- Use the main checkout, on `main`, with no uncommitted changes. Not a worktree.
- Use a terminal of your own, not one inside a worker or a check: `echo ${SF_WORKER-unset}` prints `unset`.
- Confirm that `SocialSystemsLabs/software-factories` in `.factory/factory.yaml` is the owner and name you want.

In every terminal you use for this run:

```sh
cd /Users/bpallam2/Desktop/SocialSystemsLab/software-factories
export PATH=/Users/bpallam2/.nvm/versions/node/v24.20.0/bin:$PATH
sf() { node /Users/bpallam2/Desktop/SocialSystemsLab/software-factories/packages/cli/src/main.ts "$@"; }
```

The function works from any directory. `sf` is not on your `PATH` otherwise.

## 1. Set up

```sh
npm ci
npm run build -w @sf/web
sf register .
```

You see `sf: registered <path>` and the path of the config file.

`register` writes only the factory's path. Add the account and its tree, once:

```sh
cat >> ~/.config/software-factories/config.yaml <<'EOF'
accounts:
  personal:
    env: {}
trees:
  - path: ~/Desktop/SocialSystemsLab
    accounts: [personal]
EOF
```

`env: {}` means the login stored in `~/.claude`.

```sh
sf trust .
```

Claude Code opens. Accept the folder, run `/status`, and check that the login is your personal one. Then `/exit`.

```sh
sf validate
```

You see `sf: valid, 0 errors`.

## 2. Start the daemon

In a second terminal (with the three lines above), in the foreground:

```sh
sf daemon run
```

You see `sf: the daemon listens on http://127.0.0.1:7411`. Do not run `sf daemon install`. If nothing prints, the daemon is still waiting for hc.

## 3. Apply and open the page

```sh
sf plan
sf apply
sf apply
sf ui
```

You see:

- `plan`: `+ 4 roles, + 2 checks, + 4 stages`, then one line per change.
- `apply`: `sf: applied <hash>`.
- the second `apply`: `sf: no changes`.
- `ui`: the page opens with the factory `software-factories`. It can take up to 60 seconds to show the applied definition.

## 4. Give the work item

The task: the rule that finds the user config directory is written in four places.

```sh
sf work "Export the config directory rule from @sf/definition" --body 'The rule "SF_CONFIG_DIR, or ~/.config/software-factories" is written in packages/agents/src/claude-code.ts, packages/cli/src/context.ts, packages/daemon/src/main.ts, and packages/daemon/src/runtime/context.ts. Export one function from packages/definition and use it in all four places. Done when the default path is built in one place, a relative SF_CONFIG_DIR gives an absolute path everywhere, and npm run typecheck and npm test pass.'
```

You see `sf: created sf-1`. On the page, `sf-1` is `running`. The timeline shows the worktree, then `npm ci`, then the planner's run in stage `plan`. The direction panel shows the planner's latest steps.

The worktree is next to the checkout, named `software-factories.sf-sf-1-...`.

## 5. Attach

While the planner runs:

```sh
sf attach sf-1
```

You see the live Claude Code session. Look only: leave with hc's detach key, and do not interrupt it.

## 6. Steer

When the stage is `implement` and the implementer is working, type this in the thread of `sf-1`:

> Also add a test in packages/definition for a relative SF_CONFIG_DIR.

The implementer receives it. If it is not working at that moment, the thread says that nothing was typed.

## 7. Kill the daemon

While the implementer works, in the first terminal:

```sh
sf daemon pid
hc ls --label sf.item=sf-1
kill -9 $(sf daemon pid)
```

The daemon's terminal shows that it was killed. The worker keeps running. Start the daemon again there:

```sh
sf daemon run
```

Then:

```sh
sf show sf-1
hc ls --label sf.item=sf-1
```

You see `sf-1` still `running` with the same worker terminal, and no second worker. The page reconnects by itself.

## 8. Checks and review

After the implementer reports:

- `typecheck` and `test` run in their own terminals. A failure sends the item back to `implement` with the output, with nothing for you to do.
- The reviewer reports. On `changes_requested` the item returns to `implement`.
- On `approve` the item is `waiting`, and the room shows `sf-1 needs you` with the diff and the buttons `merge` and `revise`.

If the item is `blocked` instead, `sf show sf-1` gives the reason.

## 9. Answer the gate and see the merge

Read the diff, then press `merge` (or `sf answer sf-1 merge`).

```sh
sf show sf-1
git log -2 --format='%h %G? %s'
wt list
hc ls --label sf.item=sf-1
```

You see `sf-1` `done`, one new commit on `main` named `Export the config directory rule from @sf/definition (sf-1)`, `G` for its signature, and no worktree or terminal left for `sf-1`. Nothing is pushed.

PLAN section 1 also expects a `Work-Item: sf-1` trailer. The code does not write one today.

## 10. A permission prompt from the room

WP-12 asks for one prompt answered from the room. Do this after `sf-1` is done.

1. In `.factory/workers/implementer/worker.md`, change `unlisted: deny` to `unlisted: ask`. Do not commit it.
2. `sf apply --working-copy`
3. Create the item:

   ```sh
   sf work "Say what the daemon pid command prints" --body 'In packages/cli, add one short comment above the "daemon pid" command saying it prints the bare process id. Before you report, run `npm ls --depth=0` and include its output.'
   ```

   If no prompt appears, record it and go on.

4. When the item needs you, read the screen on the page and press `1`. If `1` does nothing, use `down`, `enter`, or `esc`.
5. Restore the role: `git checkout -- .factory/workers/implementer/worker.md`, then `sf apply`.
6. Merge the item, or `sf cancel sf-2`.

The item keeps the definition it started with, so step 5 does not change it.

## Stop

`Ctrl-C` in the daemon's terminal.

## Watch for

None of these has been checked against real hc, wt, and Claude Code together.

| What | What you would see | What to do |
|---|---|---|
| Trust is read from the wrong file (R10) | `apply` says Claude Code does not trust the checkout after `sf trust` | Record where `.claude.json` is |
| A worktree does not inherit trust | The room shows a trust prompt | Answer it, and record it |
| hc's shell has a different `PATH` | A worker fails at launch with `claude` not found, or `setup-1` fails | Read the check log or `sf show` |
| The hc core carries `SF_WORKER` | Every worker fails at launch | Start hc from a clean shell |
| A worker's `node` is older than 24 | The implementer's `npm test` fails while the `test` check passes | Add `PATH` under `accounts.personal.env` |
| A needed command is not allowed | The run lists it as refused | Add the rule to the role, commit, apply |
| The skill tool is refused under `dontAsk` | `durable-tasks` shows as refused | Allow it in the role |
| `hc keys` and digit keys (R11) | `1` does not answer a prompt | Use `down`, `enter`, `esc` |
| The live `report` reminder | A worker ends without reporting | Note whether the second launch reported |
| Commit signing from the daemon | The item is `blocked` with a signing error | Unlock the key in the daemon's terminal, then `sf resume sf-1` |
| Direction panel | Empty on a run's first launch, or no plan list | Record it |

Also record every place where you had to act beyond this script.

## What happened
