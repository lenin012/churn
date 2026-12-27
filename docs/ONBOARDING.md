# Onboarding: give a repository its own factory

This guide adds a factory to a repository other than this one. `churn onboard` sets the factory up, and its first work order adapts it to the repository. The [README](../README.md) covers the machine setup and the short path.

## 1. Before you start

Finish the machine setup in the README's [Set up (once)](../README.md#set-up-once). Then sign in to `claude` and `pi`. Onboarding does not check the `claude` sign-in. It checks for a `pi` sign-in only on an installation with a side (below).

Pick a repository that meets all of these:

- **It belongs to this installation's side.** A work installation takes work repositories, and a personal one personal repositories.
- **It has at least one commit.**
- **Its checks pass on a clean checkout today, and its suite is short.** One landing runs at a time, and each runs the full suite.
- **It is on its default branch, with a clean working tree.** The factory merges only into the default branch.

### The side of the installation

An installation declares whether it is for work or for personal use, in `~/.config/churn/config.yaml`. A repository cannot declare it. A complete file:

```yaml
side: personal
accounts:
  personal:
    piSignInDir: ~/.pi/churn-personal
trees:
  - path: ~/code
    accounts: [personal]
factories:
  - path: ~/code/your-repository
```

With a `side`, Churn runs a repository only when both hold:

- **It is registered**, under `factories:`, by the path of its main checkout. Onboarding adds it.
- **Its account may run in it.** The account is the one that its `.factory/factory.yaml` names. The `trees:` entry with the longest matching path decides, and everything outside all trees is denied. A tree must hold the **parent folder** of its repositories, because worktrees are made beside each checkout.

The same applies to your checkout of Churn if it runs its own factory.

### The `pi` sign-in

The foreman, curator and lead run on `pi`. With a side, they use the sign-in in the account's `piSignInDir`, and no run starts without one. To sign in there:

```sh
PI_CODING_AGENT_DIR=~/.pi/churn-personal pi
```

Then type `/login`, and `/exit` when you are done. **Check which login the folder holds.** Churn cannot tell: it sees only that the folder has a non-empty `auth.json`, so a work folder can hold a personal login. The same is true of the Claude sign-in that the account uses.

### What a side changes for workers

A worker, and a check that it asks for, does not inherit `GH_TOKEN`, `SSH_AUTH_SOCK` or `PI_CODING_AGENT_DIR`. An account that sets one of them in `env` or `secretEnv` still gives it to its agents. So a worker cannot use your SSH agent, for a fetch, a push or an SSH commit signature. GPG signing is not affected: `gpg` finds its agent under your home directory, so a worker can still reach it. Signed-in tools and key files under your home directory stay usable too.

On every installation, with a side or not, the factory's `churn` command keeps the `hc` session that the factory was started with, whatever its caller has set.

### Without a side

An installation without `side` works as before: a repository needs no registration, any account may run outside all trees, `pi` uses the sign-in in `~/.pi/agent`, and workers inherit the three variables. A successful command of yours prints one warning on stderr, which the dashboard shows too:

```
No side is declared in <config.yaml>, so every repository outside the trees is admitted: set `side: work` or `side: personal` (docs/ONBOARDING.md)
```

A side guards against mistakes. It does not isolate one side from the other: see [the rollout notes](plan/profiles-rollout.md).

### The shell

In the commands, `CHURN_HOME` is your checkout of Churn and `REPO` is the repository you are onboarding. Run this in the terminal you use:

```sh
export CHURN_HOME=~/Desktop/SocialSystemsLab/software-factories
export REPO=~/path/to/your-repository
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
churn() { node "$CHURN_HOME/packages/cli/src/main.ts" "$@"; }
```

The `churn` function makes the commands here work before the first worker creates the installed `churn`.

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
   churn onboard "$REPO"
   ```
   On an installation that declares no side, run this in a terminal and it asks first:

   ```
   Side of this installation (work or personal, or empty to go on without one):
   ```

   Answer `work`, `personal`, or press Enter to go on without a side. Any other answer is refused, and the end of the input changes nothing. It does not ask when you give `--side` or `--yes`, when the config already has a side, or when nothing is left to do. A side needs its `trees:` entry and `pi` sign-in first (section 1).

   The side question appears only in a terminal. With other input, such as a pipe or a script, onboarding goes on without a side and prints the warning, unless you give `--side` or the config has a side. Piped input still answers `Proceed? [y/N]`, and `--yes` skips it.

   Then you see a summary and `Proceed? [y/N]`. After `y`, it writes a starter `.factory/`, commits only `.factory/` on your local default branch, declares the side if you chose one, registers the factory in your `config.yaml` and hands in a planned work order. At the end it prints the order id, `<id>/adapt-the-factory`. Nothing is pushed.

   When the side is new, the summary also names each registered repository that it would refuse, as an advisory.

   The summary may carry an advisory about commit signing or git hooks. Onboarding disables neither, and the commit stops after two minutes, so a prompt for a passphrase or a slow hook can fail it.
2. **Watch the order.** In a second terminal, set up as in section 1, run `churn dashboard` and open the address that it prints, `http://127.0.0.1:4173/`. If the port is in use, add `--port <n>`. Press Ctrl-C to stop it. The dashboard only shows: you act through the driver session or the commands that it prints. **Terminals** on the Floor page lists the terminals now running on this machine and on each remote machine that hc knows. herdr-app is for the driver and for handing in work. The starter's checks are placeholders that prove nothing, so wait for this order to land before you submit other work. The order replaces them, citing the file and line in your repository behind each choice, and keeps the roles and the blueprint. If it blocks with a question (`needs_input`), write the answer in a file and run:
   ```sh
   churn say <id>/adapt-the-factory --text-file <file>
   ```
3. **Read the diff.** The order changes `.factory/**`, which is protected, so it stops for you with `ownerAction.kind` set to `merge`. Run the exact command that its reason gives, of this form:
   ```sh
   git -C '<repo>' diff '<default branch>...churn/adapt-the-factory'
   ```
   Check these:
   - The check commands. They run in your environment, with your rights.
   - The evidence for each choice.
   - The protected paths.
   - The id, account, target, merge policy, roles and blueprint are unchanged.
4. **Merge it.**
   ```sh
   churn merge <id>/adapt-the-factory
   ```
   The merge runs in the background. Do not commit to the default branch while it runs. The new checks run on the exact commit that would land before they become the gate, and then any check that the change removes. A new or changed `runFiles` command also runs on the first tracked file, in path order, that matches its glob. If none matches, the merge blocks before it runs any command.

   A failed check lands nothing. If a worker then fixes the change, read the diff again before you merge. To confirm success, look for `merged` in the roster, and for the commits on your default branch:
   ```sh
   git -C "$REPO" log --oneline -3
   ```

## 3. After the first order

An ordinary approved order that passes the checks lands automatically on your local default branch, with no question to you. A change to a protected path, or to a declared check, waits for you. Nothing is pushed. The starter's `merge.policy` is `auto`, and only you decide whether to change it.

To hand in work, open **New work order** in herdr-app, or write what you want in a file and send it to the curator:

```sh
churn curate new --repo "$REPO" --text-file <file>
```

Add `--external` for text that you did not write, such as text that a model wrote or changed. Every draft of it waits for your **Hand in**. `churn curate list --json` shows the curator's questions and drafts. Answer with `churn curate answer <request id> --text-file <file>`, and hand in a waiting draft with `churn curate hand-in <request id>`.

## 4. Options, refusals and running it again

| Option | Does |
|---|---|
| `--id <id>` | Sets the factory's id: a lower-case letter, then at most seven lower-case letters or digits. By default it comes from the repository's name. An id that another registered factory uses is refused. |
| `--account <name>` | Picks the account when more than one may run in the repository. A sole eligible account is the default. |
| `--side <work\|personal>` | Declares the side of an installation that has none. It must match a side that is already declared. |
| `--yes` | Prints the summary and skips the questions. |

Onboarding refuses these about a side before it writes anything:

| Message | Remedy |
|---|---|
| `--side is work or personal, not "<value>"` | Give one of the two. |
| `"<answer>" is no side: answer work or personal. Nothing was changed` | Run it again and answer with one of the two, or press Enter. |
| `<config.yaml> declares the side <side>, not <other>` | Run the printed command, which leaves out `--side`. |
| `account "<name>" may not run in <dir>, which is outside every tree of this <side> installation` | Add the `trees:` lines that it prints, with the repository's parent folder. |
| `account "<name>" has no pi sign-in: …` | Set `piSignInDir` for the account, and sign in there (section 1). |
| `account "<name>" has no usable pi sign-in in its piSignInDir: …` | Sign in there with the command that it prints. |

With a side, other commands on a repository refuse in one line. `churn roster`, `churn reconcile`, `churn timing` and the dashboard name each refused repository that is registered or has unfinished work, and the remedy.

| Refusal | Remedy |
|---|---|
| `<repo> is not registered on this <side> installation` | Add the `- path:` line under `factories:` that it prints, or run `churn onboard` for a repository with no factory. |
| `account "<name>" is not in the user config` | Add it under `accounts:`. |
| `account "<name>" may not run in <dir>, which is outside every tree …` | Add a `trees:` entry for the parent folder. |
| `account "<name>" may not run in <dir>; <tree> allows: …` | Name an allowed account in `factory.yaml`, or add this one to that `trees:` entry. |
| `<repo> names no account that can be read` | Set `x-churn.account` in `.factory/factory.yaml`. |
| `<config.yaml> does not load` | Run `churn factories --json`, which shows why. Nothing is admitted until it loads. |

The `pi` sign-in messages above also refuse the intake of work. If a message ends in `is not the link to the account's sign-in: move it away`, move that file aside; Churn never removes it, because it may be a credential.

When onboarding refuses, follow the remedy that it prints. If Claude Code does not trust the repository, run the exact command that it prints, which may set the account's config folder. Accept the trust question, exit, then run the onboarding command that it printed.

What a second run does depends on `.factory/`:

- **It is absent.** Onboarding writes it.
- **It is the starter, file for file.** Onboarding does the steps that are still missing. Use the same flags.
- **It differs in any way.** Onboarding refuses, whoever wrote it. If a write stopped part way, move `.factory/` out of the repository and run onboarding again.

After the adapted `.factory/` lands, onboarding is complete. Do not run it again.

Do not cancel the first order. Its slug is fixed, and onboarding does not submit that order a second time.

## 5. Steer the work

Watch the floor on the dashboard, which you start with `churn dashboard` and stop with Ctrl-C. It only shows: you act through the driver session or the commands that it prints. A blocked order says what it needs. The dashboard lists it under **Needs you**, with the reason and the command, and `ownerAction` in `churn roster --json` names the step.

Its **Terminals** list only shows. A worker there links to its order's row on **The line** when that row is present. If hc does not answer within half a second, the page says so and the rest of the floor still shows.

| `ownerAction.kind` | What to do |
|---|---|
| `merge` | The change touches the protected paths listed with it, or changes a declared check, and then the list may be empty. Read the diff, then run `churn merge <order id>` or press **Merge**. |
| `reply` | Write what to do in a file and run `churn say <order id> --text-file <file>`, or press **Reply**. |
| `fix` | Something outside the order stopped it, such as a sign-in or an untrusted folder. Fix it, then follow the instruction shown. |
| `release` | You hold the order. Run `churn release <order id>`. |

Other commands:

| Command | Does |
|---|---|
| `churn hold <order id> [--until <order id>]` | Makes an order wait and stops its running worker, at no cost to its attempts. |
| `churn release <order id>` | Lets a held order go on. |
| `churn cancel <order id>` | Ends an order for good. |
| `churn wake <order id>` | Asks the foreman to look at an order again. |
| `hc read <terminal>` | Shows a worker's terminal. The roster names the terminal of each running attempt. |

**A refused order cannot be held or cancelled.** When a side no longer admits a repository, `hold`, `release`, `cancel`, `retire-task`, `wake`, `merge` and `say` all refuse its orders, and nothing new starts for it. Its queued work and waiting merges stay. To act on an order, first make the repository admitted again, as the refusal says, then run the command; `churn reconcile` takes up the waiting work. To stop a worker that is still running without doing that, run `hc kill <terminal>` with the terminal that the roster names.

A review sends findings back at most twice. The third request for changes since your last word blocks the order for you.

A Claude Code session can also hand in your requests, watch the floor and bring you its questions: see [Drive a factory from Claude Code](../README.md#drive-a-factory-from-claude-code).

## 6. The subscription's allowance

Every Claude worker of every project spends the same subscription. The factory reads the usage meter before it starts a worker and writes the reading to `~/.local/state/churn/allowance.json`.

| Used | New Claude workers |
|---|---|
| below 80% | start as usual |
| from 80% | one at a time in each project |
| from 95% | none; running attempts finish |

Change the two numbers in `~/.config/churn/config.yaml`:

```yaml
allowance:
  claude:
    slowPercent: 80
    holdPercent: 95
```

After a reset, held work starts at the next `churn` command, such as an open roster. No timer restarts it, and neither does the dashboard, which writes nothing. The foreman, curator and lead run on a `pi` sign-in, whose allowance the factory does not read. With a side, it is the sign-in in the account's `piSignInDir`. Without one, it is the sign-in in `~/.pi/agent`.

## 7. Where things are

| What | Where |
|---|---|
| The project's records | `~/.local/state/churn/projects/<id>/churn.sqlite` |
| An order's logs | `~/.local/state/churn/projects/<id>/orders/<order>/`, with `wake.log` (the foreman), `merge.log`, `merge/<commit>/test.log`, and `merge/<commit>/<check>.files.<hash>.log` for a `runFiles` command |
| An order's worktree | `<repository>.churn-<order>`, beside the repository |
| An order's branch | `churn/<order>` |
| A feature's branch | `churn-feature/<name>-<8 characters>` |
| Your settings | `~/.config/churn/config.yaml` |

## 8. Known gaps

These hold today. Each is on the [roadmap page](http://127.0.0.1:4173/projects/churn/roadmap/), which `churn dashboard` serves from [its data](roadmap/roadmap.json).

- **A check runs with your environment**, outside the worker's permission rules (`checks-environment`). Protect the files that decide what a check runs, such as `package.json` and CI scripts.
- **A worker is not held to the files its order names** (`hold-to-files`). The review is what catches a stray edit.
- **`setupCommands` and gates in `.factory/` are not acted on** (`loader-warnings`). `churn onboard` shows the loader's warnings.
- **`merge.policy: manual` has not run on real work.** It also needs a gate on the review stage; the example in `packages/definition/test/fixtures/example/.factory/factory.yaml` shows one.
- **Nothing tells you of a blocked order while the roster is closed** (`blocked-notice`), unless a driver session is waiting.
- **Two factories with the same id collide** (`slug-collision`). Onboarding compares the id with each registered factory that it can read. It cannot compare one that it cannot read, and nothing checks an entry that you add to `config.yaml` yourself.
- **A signing key that asks for a passphrase or a touch can stall a merge or the start of an attempt** (`signing-key`). Onboarding only advises.
- **A git hook runs at the factory's commits**, and if `core.hooksPath` points into the worktree, a worker can change it (`git-hooks`). Onboarding only advises.

## 9. Take the factory out again

1. Cancel what is open: `churn cancel <order id>` for each open order of the project. The slices of a feature and its landing order cannot be cancelled.
2. Remove the repository's line from `factories:` in `~/.config/churn/config.yaml`. With a side, this refuses every remaining command for the repository's orders, so cancel them first.
3. Remove leftover worktrees and branches. `git -C "$REPO" worktree list` and `git -C "$REPO" branch --list 'churn/*' 'churn-feature/*'` show them.
4. To undo the landed changes, move the default branch back to `before-factory`, if you made that tag. That discards every commit made since, so look at `git -C "$REPO" log before-factory..` first.
5. The project's records stay under `~/.local/state/churn/projects/<id>/`. Before you onboard again with the same id, move that folder away, so that the old first order is not reused.
