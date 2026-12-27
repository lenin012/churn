# software-factories

## What this is

You write down what you want. AI workers make the change in a separate copy of the code, and checks test it. You decide when to merge (add the change to your `main` branch).

Words used here:

- **Repository**: a project's folder of code, tracked by git.
- **Factory**: a repository's team of AI workers and their steps, written in its `.factory/` folder.
- **Work order**: what you ask for. It has a goal, which says how to know the work is done.
- **Worker**: an AI session that does one job.
- **Check**: a command that tests the change. It passes or fails.

## How it works

1. You hand in a work order.
2. The **foreman** (an AI that only gives out jobs) decides what runs next.
3. A **planner** (a worker that writes the steps) splits the work into **tasks** (small pieces of work). A small change skips this.
4. An **implementer** (a worker that changes the code) does each task, and the checks run.
5. You press **Merge**.

## What you need

- A Mac, git, and nvm (a tool that installs versions of Node).
- Node 24.20.0, installed by nvm in step 1 below. The checks need this exact version.
- `claude` (Claude Code), signed in.
- `pi`, signed in, with access to the model named in `.factory/workers/foreman/worker.md`. `pi` runs the foreman.
- `hc`, which runs the workers' terminals.
- `wt`, which makes the separate copies of the code.
- herdr-app, the app where you watch the work.

## Set up (once)

Open a terminal in your copy of the repository.

1. Install Node.
   ```sh
   nvm install
   ```
   You should see that it now uses Node 24.20.0.
2. Install the packages.
   ```sh
   npm ci
   ```
   You should see how many packages it added, and no errors.
3. Create the file `~/.config/software-factories/config.yaml` with the text below. If the file exists, add the two indented lines under its `factories:` and `accounts:` headings. Add a heading if it is missing. Change the path to where your copy is.
   ```yaml
   factories:
     - path: ~/path/to/software-factories
   accounts:
     personal: {}
   ```
   Keep the name `personal`: it must match `x-sf.account` in `.factory/factory.yaml`. The `{}` means your normal Claude login.
4. Start Claude Code.
   ```sh
   claude
   ```
   You should see Claude Code open. The first time, it asks whether you trust this folder.
5. Accept the trust question.
6. Type `/exit`. You should be back in your terminal.
7. Add the three factory panels to herdr-app.
   ```sh
   sh herdr-app/install.sh
   ```
   You should see no output. That means it worked.

## Your first work order

Send the first one from the terminal. This also sets up the `sf` command that herdr-app uses. Until then, "New work order" in herdr-app does not work.

1. Switch to the right Node.
   ```sh
   nvm use
   ```
   You should see that it now uses Node 24.20.0.
2. Write your goal into a file.
   ```sh
   echo "Add the file docs/HELLO.md with one line that says hello." > ~/first-goal.txt
   ```
   You should see no output.
3. Hand in the work order.
   ```sh
   node packages/sf/src/main.ts order --title "Say hello" --goal-file ~/first-goal.txt --slug first-order --direct
   ```
   You should see one line of JSON (text that programs can read). It holds the order id, `sf/first-order`. `--direct` means this is a small change, so no plan is made.
4. Open **Factory roster** from the herdr-app command palette (its searchable list of actions). The **roster** is the list of work orders and their progress. If it reports an error, wait a minute. If the error stays, go to "If something goes wrong".
5. When **Merge** appears, press it. This changes only the `main` on your computer. Nothing is sent to GitHub.

## Every day after that

1. Open **New work order** in herdr-app.
2. Pick the repository.
3. Write a title.
4. Write a goal that says what must be true when the work is done. For example:
   > `docs/HELLO.md` has a second line that says goodbye. The first line is unchanged. No other file changes.
5. For small work, turn on **Small change: skip the plan**.
6. Press **Hand in**.
7. Watch the roster.
8. When **Merge** appears, press it.

## Drive a factory from Claude Code

A Claude Code session can hand in your work, watch it, and bring you its questions.

You need these:

- Node 24, and `pi`, signed in.
- Your project in `config.yaml`, with its account, and a curator in its `.factory/workers/curator/worker.md`.
- The `sf` command on your `PATH`. Your first work order creates it in `~/.local/state/software-factories/bin`.

1. In your copy of this repository, copy the skill (instructions for Claude Code).
   ```sh
   mkdir -p ~/.claude/skills/sf-driver
   cp skills/sf-driver/SKILL.md skills/sf-driver/wait.mjs ~/.claude/skills/sf-driver/
   ```
2. In the main folder of your project, add `sf` to your `PATH` and start a new session.
   ```sh
   export PATH="$HOME/.local/state/software-factories/bin:$PATH"
   claude
   ```
3. Tell it what you need.

Your project does not need a copy of this repository inside it. To update the skill, copy it again.

## If something goes wrong

- An order marked `blocked` has stopped and shows why. Fix the cause, press **Reply**, and say what to do.
- To see why a check failed, click the failed check (✗). You should see the end of its log (the record of what it printed).

If the roster cannot open yet, use the terminal:

1. Ask for the roster.
   ```sh
   node packages/sf/src/main.ts roster --json
   ```
   You should see your orders as JSON. A blocked order has a `reason`.
2. If that does not explain it, read the file `~/.local/state/software-factories/projects/sf/orders/first-order/wake.log`. It records what the foreman did.
3. Fix the cause. See "Common causes" below.
4. Write what to do next in a new text file.
5. Send it. Put the name of your file in place of `<file>`.
   ```sh
   node packages/sf/src/main.ts say sf/first-order --text-file <file>
   ```
   You should see one line of JSON. The order starts again.

Common causes:

- **The repository is not trusted.** Run `claude` in it, accept the trust question, and type `/exit`.
- **The account is missing from the config.** The order command shows this error. Add `personal: {}` under `accounts`, then hand in the order again.
- **`pi` is not signed in.** Sign in to `pi`, then reply.
- **Every worker is busy.** The factory runs only a few workers at once. Wait for one to finish, then reply.

## Learn more

- [docs/ONBOARDING.md](docs/ONBOARDING.md): give another repository its own factory.
- [AGENTS.md](AGENTS.md): commands and layout.
- [docs/adr/README.md](docs/adr/README.md): decisions and words.
- [docs/plan/BACKLOG.md](docs/plan/BACKLOG.md): what is missing.
