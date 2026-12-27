# software-factories

## What this is

You write down what you want. AI workers make the change in a separate copy of the code, a review reads it, and checks test it. An ordinary change then lands (is added to your local `main`, or other default branch) by itself. A change to a protected file waits for you to merge it.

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
4. An **implementer** (a worker that changes the code) does each task.
5. A **reviewer** (a worker that reads the change) approves it or sends it back.
6. The checks run, and the change lands on your local default branch. An ordinary order that is approved and passes the checks lands with no question to you. A change to a protected path (a file the factory guards), or to a declared check, waits for you to press **Merge**.

Nothing is pushed: nothing is sent to GitHub.

## What you need

- A Mac, git, and nvm (a tool that installs versions of Node).
- Node 24.20.0, installed by nvm in step 1 below. The checks of this repository need this exact version.
- `claude` (Claude Code), signed in.
- `pi`, signed in, with access to the models named in the starter's [foreman](packages/sf/assets/starter-factory/workers/foreman/worker.md), [curator](packages/sf/assets/starter-factory/workers/curator/worker.md) and [lead](packages/sf/assets/starter-factory/workers/lead/worker.md) files. `pi` runs these three.
- `hc`, which runs the workers' terminals.
- `wt`, which makes the separate copies of the code.
- herdr-app, the app where you run the driver (your Claude Code session, below) and hand in work. You watch the work on the [dashboard](#watch-the-work).

## Set up (once)

Open a terminal in your copy of this repository.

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
3. Create the file `~/.config/software-factories/config.yaml` with the text below. If the file exists, add the indented line under its `accounts:` heading. Add the heading if it is missing.
   ```yaml
   accounts:
     personal: {}
   ```
   The `{}` means your normal Claude login. `sf onboard` adds each repository that it sets up to this file.
4. Add the three factory panels to herdr-app.
   ```sh
   sh herdr-app/install.sh
   ```
   You should see no output. That means it worked.

To run the factory that this repository already has, also add these lines to the same file, with the path of your copy. `sf onboard` refuses this repository, because its `.factory/` is not the starter.

```yaml
factories:
  - path: ~/path/to/software-factories
```

## Give a repository its factory

`sf onboard` writes a starter factory into a repository, and hands in a first work order that adapts it. Before you start, read what the repository must be like in the [onboarding guide](docs/ONBOARDING.md#1-before-you-start).

1. Set up your terminal. `SF_HOME` is your copy of software-factories, and `REPO` is the repository you are setting up. Change both paths.
   ```sh
   export SF_HOME=~/Desktop/SocialSystemsLab/software-factories
   export REPO=~/path/to/your-repository
   export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
   sf() { node "$SF_HOME/packages/sf/src/main.ts" "$@"; }
   ```
2. Run onboarding.
   ```sh
   sf onboard "$REPO"
   ```
   You should see a summary and the question `Proceed? [y/N]`. Type `y`. At the end it prints the order id, `<id>/adapt-the-factory`. If it refuses, for example because Claude Code does not trust the repository, do what it prints.
3. Watch that order. In a second terminal, set up as in step 1, start the [dashboard](#watch-the-work) and open the address that it prints.
   ```sh
   sf dashboard
   ```
   Wait until the order shows under **Needs you** with a `sf merge` command. Its reason holds a `git diff` command. This order changes `.factory/`, which is protected, so it waits for you.
4. Run that command and read the diff. The [onboarding guide](docs/ONBOARDING.md#2-onboard-the-repository) says what to check.
5. Merge it. Put the printed order id in place of `<order id>`.
   ```sh
   sf merge <order id>
   ```
   The new checks run on the exact commit that would land. A failed check lands nothing. To confirm success, look for the order under **Landed** on the dashboard.

herdr-app's **New work order** works after the first worker starts, because that creates the installed `sf` command that herdr-app uses.

## Every day after that

1. Open **New work order** in herdr-app.
2. Pick the repository.
3. Write a title.
4. Write a goal that says what must be true when the work is done. For example:
   > `docs/HELLO.md` has a second line that says goodbye. The first line is unchanged. No other file changes.
5. For small work, turn on **Small change: skip the plan**.
6. Press **Hand in**.
7. Watch the order on the [dashboard](#watch-the-work).
8. Merge only if the dashboard asks for it under **Needs you**: run the command that it shows, or press **Merge** in herdr-app. Ordinary approved work lands by itself, because the starter sets `merge.policy: auto`. Only you decide whether to change that.

## Watch the work

The dashboard is a page in your browser that shows every project: what needs you, the work on the line, what landed, and the allowance.

```sh
sf dashboard
```

It prints `http://127.0.0.1:4173/`. Open that address. If the port is in use, give another with `sf dashboard --port <n>`. Press Ctrl-C to stop it.

The dashboard only shows. To act, tell the [driver session](#drive-a-factory-from-claude-code), or run the commands that it prints.

## Drive a factory from Claude Code

A Claude Code session can hand in your work, watch it, and bring you its questions.

You need these:

- Node 24, and `pi`, signed in.
- A project that you set up with `sf onboard`.
- The `sf` command on your `PATH`. The first worker that starts creates it in `~/.local/state/software-factories/bin`.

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

If the roster cannot open yet, use the terminal, set up as in step 1 of "Give a repository its factory":

1. Ask for the roster.
   ```sh
   sf roster --json
   ```
   You should see your orders as JSON. A blocked order has a `reason`.
2. If that does not explain it, read the file `~/.local/state/software-factories/projects/<id>/orders/<order>/wake.log`. It records what the foreman did.
3. Fix the cause. See "Common causes" below.
4. Write what to do next in a new text file.
5. Send it. Put the order id in place of `<order id>`, and the name of your file in place of `<file>`.
   ```sh
   sf say <order id> --text-file <file>
   ```
   You should see one line of JSON. The order starts again.

Common causes:

- **The repository is not trusted.** Run the command that the message prints, accept the trust question, and exit.
- **The account is missing from the config.** Follow the remedy that the message prints. For your normal Claude login, add `personal: {}` under `accounts`.
- **`pi` is not signed in.** Sign in to `pi`, then reply.
- **Every worker is busy.** The factory runs only a few workers at once. Wait for one to finish, then reply.

## Work on this repository

To change software-factories itself, run these from the top folder of your copy:

- `npm run typecheck` checks the types of every package.
- `npm test` runs the tests of every package.
- `npm test -w @churn/wt` runs the tests of one package, here `wt`.

Results are never reused: each run does the work again. [AGENTS.md](AGENTS.md) has the rules for this repository.

## Learn more

- [docs/ONBOARDING.md](docs/ONBOARDING.md): the full onboarding guide, with options, refusals, steering and removal.
- [AGENTS.md](AGENTS.md): commands and layout.
- [docs/adr/README.md](docs/adr/README.md): decisions and words.
- [docs/plan/BACKLOG.md](docs/plan/BACKLOG.md): what is missing.
