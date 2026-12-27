# Onboarding: give a repository its own factory

This guide adds a factory to a repository other than this one, and takes it through three trial runs. `sf onboard` sets the factory up, and its first work order adapts it to the repository. The [README](../README.md) covers the factory of this repository itself.

## 1. Before you start

Finish the machine setup in the README's [Set up (once)](../README.md#set-up-once). Then sign in to `claude` and `pi`. Onboarding does not check either sign-in.

Pick a repository that meets all of these:

- **It is a personal repository.** The factory's Claude workers use your personal subscription. Nothing yet tells a work setup from a personal one (roadmap item `profiles`), so a work repository gets no factory until that lands.
- **It has at least one commit.**
- **Its checks pass on a clean checkout today, and its suite is short.** One landing runs at a time, and each runs the full suite.
- **It is on its default branch, with a clean working tree.** The factory merges only into the default branch.

In `~/.config/software-factories/config.yaml`, keep an account that may run in the repository. A tree with no account keeps the personal sign-in out of a work folder:

```yaml
accounts:
  personal: {}
trees:
  - path: ~/work
    accounts: []
```

In the commands, `SF_HOME` is your checkout of software-factories and `REPO` is the repository you are onboarding. Run this in the terminal you use:

```sh
export SF_HOME=~/Desktop/SocialSystemsLab/software-factories
export REPO=~/path/to/your-repository
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
sf() { node "$SF_HOME/packages/sf/src/main.ts" "$@"; }
```

The `sf` function makes the commands here work before the first worker creates the installed `sf`.

Trust the repository in Claude Code. Run this, accept the trust question, then type `/exit`:

```sh
cd "$REPO" && claude
```

If you like, mark where the default branch is, so that you can go back:

```sh
git -C "$REPO" tag before-factory
```

## 2. Onboard the repository

1. **Run onboarding.**
   ```sh
   sf onboard "$REPO"
   ```
   You should see a summary and one question, `Proceed? [y/N]`. After `y`, it writes a starter `.factory/`, commits only `.factory/` on your local default branch, registers the factory in your `config.yaml` and hands in a planned work order. At the end it prints the order id, `<id>/adapt-the-factory`. Nothing is pushed.

   The summary may carry an advisory about commit signing or git hooks. Onboarding disables neither, and the commit stops after two minutes, so a prompt for a passphrase or a slow hook can fail it.
2. **Watch the order.** Watch `<id>/adapt-the-factory` with `sf roster --json`, or in herdr-app's **Factory roster**. The starter's checks are placeholders that prove nothing, so wait for this order to land before you submit other work. The order replaces them, citing the file and line in your repository behind each choice, and keeps the roles and the blueprint. If it blocks with a question (`needs_input`), write the answer in a file and run:
   ```sh
   sf say <id>/adapt-the-factory --text-file <file>
   ```
3. **Read the diff.** The order changes `.factory/**`, which is protected, so it stops for you with `ownerAction.kind` set to `merge`. Run the exact command that its reason gives, of this form:
   ```sh
   git -C '<repo>' diff '<default branch>...sf/adapt-the-factory'
   ```
   Check these:
   - The check commands. They run in your environment, with your rights.
   - The evidence for each choice.
   - The protected paths.
   - The id, account, target, merge policy, roles and blueprint are unchanged.
4. **Merge it.**
   ```sh
   sf merge <id>/adapt-the-factory
   ```
   The merge runs in the background. Do not commit to the default branch while it runs. The new checks run on the exact commit that would land before they become the gate, and then any check that the change removes. A new or changed `runFiles` command also runs on the first tracked file, in path order, that matches its glob. If none matches, the merge blocks before it runs any command.

   A failed check lands nothing. If a worker then fixes the change, read the diff again before you merge. To confirm success, look for `merged` in the roster, and for the commits on your default branch:
   ```sh
   git -C "$REPO" log --oneline -3
   ```

## 5. Three trial runs

Each run exercises more of the line. Watch each in herdr-app's **Factory roster**, or with `sf roster --json`.

### Run 1: a direct order

This proves that workers start, commit, pass the checks and land. It skips the curator and the planner.

```sh
echo "Add the file docs/HELLO.md with one line that says hello. No other file changes." > /tmp/hello-goal.txt
sf order --repo "$REPO" --title "Say hello" --goal-file /tmp/hello-goal.txt --slug hello --direct
```

You should see one line of JSON with the order id, `<id>/hello`. Then, in order: an implementer writes the file and runs the typecheck, a reviewer approves, and the merge runs the install, the typecheck and the full suite on the exact commit. With `policy: auto` it lands by itself. `git -C "$REPO" log --oneline -3` then shows the commit on your default branch.

### Run 2: a curated work order

This is the everyday route. You write what you want in your own words; the curator reads the repository, asks what it cannot find out, and drafts a work order.

```sh
sf curate new --repo "$REPO" --text-file /tmp/request.txt
sf curate list --json
```

- If the request's state is `asked`, the curator has questions. Write the answers in a file and run `sf curate answer <request id> --text-file <file>`.
- If the state is `drafted`, read the draft and run `sf curate hand-in <request id>`. A single work order with no assumptions is handed in by the factory itself.
- **Curator requests** in herdr-app's command palette shows the same questions and drafts.

A planner then cuts the order into steps before the implementer starts.

Text that a model wrote or changed is not your own words. It goes in with `sf curate new --external`, and every draft of it waits for your **Hand in**.

### Run 3: a feature

Ask for something that needs two parts, one built on the other. The curator proposes a feature of slices, and you hand it in.

- Each slice is a work order of its own. An implementer writes it, a reviewer approves it, and it lands on a feature branch `sf-feature/…` with no test run.
- When every slice has landed, a landing order `<id>/land-…` starts. A tester-fixer runs the checks on the whole feature and fixes what fails.
- The whole feature then passes the full gate once and lands on the default branch.

This run shows whether the repository's tests can be run file by file (`runFiles`) and whether a tester-fixer can repair a red suite there.

## 6. Steer the work

A blocked order says what it needs. The roster shows the reason, and `ownerAction` in `sf roster --json` names the step.

| `ownerAction.kind` | What to do |
|---|---|
| `merge` | The change touches the protected paths listed with it. Read the diff, then run `sf merge <order id>` or press **Merge**. |
| `reply` | Write what to do in a file and run `sf say <order id> --text-file <file>`, or press **Reply**. |
| `fix` | Something outside the order stopped it, such as a sign-in or an untrusted folder. Fix it, then follow the instruction shown. |
| `release` | You hold the order. Run `sf release <order id>`. |

Other commands:

| Command | Does |
|---|---|
| `sf hold <order id> [--until <order id>]` | Makes an order wait and stops its running worker, at no cost to its attempts. |
| `sf release <order id>` | Lets a held order go on. |
| `sf cancel <order id>` | Ends an order for good. |
| `sf wake <order id>` | Asks the foreman to look at an order again. |
| `hc read <terminal>` | Shows a worker's terminal. The roster names the terminal of each running attempt. |

A review sends findings back at most twice. The third request for changes since your last word blocks the order for you.

## 7. Let a Claude Code session drive

A Claude Code session can hand in your requests, watch the floor and bring you its questions.

1. Install or refresh the skill.
   ```sh
   mkdir -p ~/.claude/skills/sf-driver
   cp "$SF_HOME"/skills/sf-driver/SKILL.md "$SF_HOME"/skills/sf-driver/wait.mjs ~/.claude/skills/sf-driver/
   ```
2. Start a session in the repository's main folder, with `sf` on the `PATH`.
   ```sh
   cd "$REPO" && claude
   ```
3. Tell it what you need.

The session waits with `node ~/.claude/skills/sf-driver/wait.mjs`, which reports a blocked order, a question, a draft to hand in, a landing, a failed request, an allowance hold and an attempt that runs long.

## 8. The subscription's allowance

Every Claude worker of every project spends the same subscription. The factory reads the usage meter before it starts a worker and writes the reading to `~/.local/state/software-factories/allowance.json`.

| Used | New Claude workers |
|---|---|
| below 80% | start as usual |
| from 80% | one at a time in each project |
| from 95% | none; running attempts finish |

Change the two numbers in `~/.config/software-factories/config.yaml`:

```yaml
allowance:
  claude:
    slowPercent: 80
    holdPercent: 95
```

After a reset, held work starts at the next `sf` command, such as an open roster. No timer restarts it. The foreman, curator and lead run on the `pi` sign-in, whose allowance the factory does not read.

## 9. Where things are

| What | Where |
|---|---|
| The project's records | `~/.local/state/software-factories/projects/<id>/sf.sqlite` |
| An order's logs | `~/.local/state/software-factories/projects/<id>/orders/<order>/`, with `wake.log` (the foreman), `merge.log`, and `merge/<commit>/test.log` |
| An order's worktree | `<repository>.sf-<order>`, beside the repository |
| An order's branch | `sf/<order>` |
| A feature's branch | `sf-feature/<name>-<8 characters>` |
| Your settings | `~/.config/software-factories/config.yaml` |

## 10. Known gaps

These hold today. Each is on the [roadmap](roadmap/roadmap.json).

- **No work repositories** until the factory tells a work setup from a personal one (`profiles`).
- **A check runs with your environment**, outside the worker's permission rules (`checks-environment`). Protect the files that decide what a check runs, such as `package.json` and CI scripts.
- **A worker is not held to the files its order names** (`hold-to-files`). The review is what catches a stray edit.
- **`setupCommands` and gates in `.factory/` are not acted on**, and the loader's warnings show only in the check of step 3 (`loader-warnings`).
- **`merge.policy: manual` has not run on real work.** It also needs a gate on the review stage; the example in `packages/definition/test/fixtures/example/.factory/factory.yaml` shows one. Use `auto` for the trial, and `before-factory` to go back.
- **Nothing tells you of a blocked order while the roster is closed** (`blocked-notice`), unless a driver session is waiting.
- **Two factories with the same id collide** (`slug-collision`). Nothing checks this when you add a repository by hand, so compare `x-sf.id` with the other factories in `config.yaml` yourself.
- **A factory is registered by hand**, and folder trust is checked only when a worker first starts (`register-factory`).

## 11. Take the factory out again

1. Cancel what is open: `sf cancel <order id>` for each open order of the project.
2. Remove the repository's line from `factories:` in `~/.config/software-factories/config.yaml`.
3. Remove leftover worktrees and branches. `git -C "$REPO" worktree list` and `git -C "$REPO" branch --list 'sf/*' 'sf-feature/*'` show them.
4. To undo the landed changes, move the default branch back to `before-factory`. That discards every commit made since, so look at `git -C "$REPO" log before-factory..` first.
5. The project's records stay under `~/.local/state/software-factories/projects/<id>/` until you delete that folder.
