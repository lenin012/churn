# Onboarding: give a repository its own factory

This guide adds a factory to a repository other than this one, and takes it through three trial runs. The [README](../README.md) covers the factory of this repository itself.

At the end the repository has a `.factory/` folder, the machine knows it as a project, and you have handed in a small change, a curated work order and a feature.

In the commands, `SF_HOME` is your checkout of software-factories and `REPO` is the repository you are onboarding. Set both once in the terminal you use:

```sh
export SF_HOME=~/Desktop/SocialSystemsLab/software-factories
export REPO=~/path/to/your-repository
export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$HOME/.local/state/software-factories/bin:$PATH"
```

## 1. Choose the repository

Pick a repository that meets all of these:

- **It is a personal repository.** The factory's Claude workers use your personal subscription. Nothing yet tells a work setup from a personal one (roadmap item `profiles`), so a work repository gets no factory until that lands.
- **Its checks pass on a clean checkout today.** Every landing runs the install, the static check and the whole test suite. A suite that is already red blocks every order.
- **Its suite is short.** One landing runs at a time, and each runs the full suite. A suite of a few minutes is fine. A suite of half an hour makes every order wait that long.
- **Its default branch is the branch you want changes on.** The factory merges only into the default branch.
- **Its working tree is clean.** Run `git -C "$REPO" status --short`. You should see no output.

What the factory does to it:

- It commits `.factory/` to the default branch (you do this in step 4).
- It makes one worktree for each work order, as a sibling folder named `<repository>.sf-<order>`, on a branch `sf/<order>`.
- With `merge.policy: auto`, an approved change that passes every check lands on your **local** default branch with no one asked. A change to a protected path waits for you.
- It never pushes. What reaches the remote is what you push.

Before the first run, mark where the default branch is, so that you can go back:

```sh
git -C "$REPO" branch before-factory
```

## 2. Check the machine

Run each line. Each must print a version and no error.

```sh
node --version      # v24.20.0
claude --version    # Claude Code, signed in with the personal subscription
pi --version        # signed in, with access to the models in .factory/workers/{foreman,curator,lead}/worker.md
hc --version
wt --version
sf roster --json | head -c 200
```

If `sf` is not found, hand in the README's first work order in this repository once: that creates `~/.local/state/software-factories/bin/sf`.

Two settings of git decide whether a commit can stall:

```sh
git -C "$REPO" config --get commit.gpgsign
git -C "$REPO" config --get core.hooksPath; ls "$REPO/.git/hooks" | grep -v '\.sample$'
```

- If commits are signed with a key that asks for a touch or a passphrase, a merge or the start of an attempt stops at its 2 minute limit (`signing-key`). Use a key that does not ask, or turn signing off for this repository.
- Git's own hooks, such as `pre-commit`, run at every commit the factory makes (`git-hooks`). A slow or interactive hook stalls it the same way.

## 3. Write the repository's `.factory/`

Start from this repository's factory and change what is specific to it.

1. Copy it, without the project memory.
   ```sh
   cp -R "$SF_HOME/.factory" "$REPO/.factory"
   rm -rf "$REPO/.factory/hooks" "$REPO/.factory/skills"
   for f in "$REPO"/.factory/workers/*/worker.md; do
     sed -i '' -e '/mcp__ai-memory__/d' \
       -e 's/, mcp__ai-memory__memory_query, mcp__ai-memory__memory_read_page, mcp__ai-memory__memory_recent//' "$f"
   done
   ```
2. Open `$REPO/.factory/factory.yaml`. Change the top of the file, down to `blueprint:`, to fit the repository. Leave `blueprint:` and everything under it as it is. This is the whole top part for a Node repository that tests with Vitest:
   ```yaml
   schemaVersion: "0.2.0"
   name: demo
   description: A first factory for the demo repository.

   codeForges: [github]
   repositories:
     - owner: your-github-name
       name: demo

   workerDefaults:
     harness:
       type: claude-code
       model: sonnet
     runner: mac
     x-sf:
       guidance: [AGENTS.md]

   x-sf:
     id: demo
     account: personal
     merge:
       policy: auto
       target: main
     limits:
       workers: 4
       attempts: 3
     protectedPaths:
       - .factory/**
       - AGENTS.md
       - "**/package.json"
       - package-lock.json
       - .github/**
       - ".env*"
       - "**/*.pem"
     checks:
       install:
         run: 'PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH" npm ci'
         timeoutMinutes: 5
         workerDefault: false
       typecheck:
         run: 'PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH" npm run typecheck'
         timeoutMinutes: 5
       test:
         run: 'PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH" npm test'
         timeoutMinutes: 15
         runFiles:
           files: "test/**/*.test.ts"
           run: 'PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH" npx vitest run'
   ```
3. Check each of these lines against the repository.

   | Line | Rule |
   |---|---|
   | `x-sf.id` | A lowercase letter, then up to 7 lowercase letters or digits. No other factory on this machine may use it. It names the project's state folder and starts every order id. |
   | `x-sf.account` | A name under `accounts:` in `~/.config/software-factories/config.yaml`. Keep `personal`. |
   | `merge.target` | The repository's default branch. Any other branch is refused. |
   | `guidance` | Files in the repository that every worker reads, such as `AGENTS.md` or `CLAUDE.md`. Each must exist. An `@` import inside one is not followed. |
   | `protectedPaths` | Files that only your own merge may change: the factory itself, dependency manifests, CI, secrets. |
   | `checks.install` | The command that makes a new worktree ready. Keep `workerDefault: false`: it turns on the full gate at the merge. |
   | `checks.typecheck` | The fast static check, with no test in it. **Keep this name.** An implementer proves only the check called `typecheck`, and the tester-fixer needs one of that name. In a repository without types, put the linter or the compiler here. |
   | `checks.test` | The whole suite. It runs once for each landing. |
   | `checks.test.runFiles` | `files` is the glob of your test files. `run` is the command that runs only the files given to it; the factory adds them as arguments at the end. A tester-fixer uses it to run single files. |

   A check runs in a plain shell that does not load your profile. Put the `PATH` of your tools in the command, as the example does.
4. Bring the worker files in line with the repository. Each is short.

   | File | Change |
   |---|---|
   | `workers/implementer/worker.md`, `workers/tester-fixer/worker.md`, `workers/spiker/worker.md` | If the install command is not `npm ci`, change `"Bash(npm ci)"` in the allow list and the sentence "Set up a new worktree with exactly `npm ci`". |
   | `stages/implement.md` | The same sentence about `npm ci`. |
   | `workers/planner/worker.md` | It says to read `docs/adr/README.md` first. Name the file that holds this repository's decisions, or cut the sentence. |
   | `workers/curator/worker.md` | In the front matter, `guidance` must list only files that exist. In the text, "the decisions in docs/adr" and the `spikes/<name>/` folder are this repository's conventions; change them to yours. |
   | `workers/spiker/worker.md` | It works under `spikes/<name>/`. Keep or rename the folder to match the curator. |
   | `runners/mac.yaml` | Set `setupCommands` to your install command. The runtime does not run it yet; a worker runs the install itself. |

   The foreman, curator and lead run on `pi` with the models named in their files. The planner, reviewer and tester-fixer run on Claude `opus`; the implementer and spiker on `sonnet`.
5. Check that the factory loads.
   ```sh
   node --input-type=module -e '
     import { loadDefinition, directorySource } from "'"$SF_HOME"'/packages/definition/src/index.ts";
     const r = await loadDefinition(directorySource(process.argv[1]));
     console.log(r.ok ? "ok" : "not ok");
     for (const p of r.problems) console.log(p.level, `.factory/${p.file}${p.path}:`, p.message);
   ' "$REPO"
   ```
   You should see `ok`. Each other line names a file, a place in it and what is wrong. A `warning` does not stop the factory.
6. Run the three checks by hand, in the repository, exactly as written in `factory.yaml`. Each must pass before the first order.

## 4. Register, trust and commit

1. Add the repository to `~/.config/software-factories/config.yaml`, under `factories:`.
   ```yaml
   factories:
     - path: /Users/you/Desktop/SocialSystemsLab/software-factories
     - path: /Users/you/path/to/your-repository
   ```
   You should then see it in the output of `sf factories --json`. herdr-app's **New work order** offers the repositories of this list.
2. Check `trees:` in the same file. A repository inside a listed tree runs only with the accounts that tree allows; a repository outside every tree runs with any known account. To keep the personal sign-in out of a work folder for good, list that folder with no account:
   ```yaml
   trees:
     - path: ~/work
       accounts: []
   ```
3. Trust the folder in Claude Code. A worker cannot start in a folder that Claude Code has not been told to trust.
   ```sh
   cd "$REPO" && claude
   ```
   Accept the trust question, then type `/exit`.
4. Commit the factory to the default branch. Worktrees are made from it.
   ```sh
   git -C "$REPO" add .factory
   git -C "$REPO" commit -m "chore: add a local software factory definition"
   ```
   This commit travels with the branch when you push. Until you push, it is on your machine only.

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
