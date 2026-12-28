# Churn

## What this is

You write down what you want. AI workers make the change in a separate copy of the code, a review reads it, and checks test it. An ordinary change then lands (is added to your local `main`, or other default branch) by itself. A change to a protected file waits for you to merge it.

Words used here:

- **Repository**: a project's folder of code, tracked by git.
- **Factory**: a repository's team of AI workers and their steps, written in a `.factory/` folder. That folder is in the factory's project home, or in the repository itself if it has no home.
- **Project home**: a git repository of its own, outside your code, that holds one factory.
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
- `pi`, signed in, with access to the models named in the starter's [foreman](packages/cli/assets/starter-factory/workers/foreman/worker.md), [curator](packages/cli/assets/starter-factory/workers/curator/worker.md) and [lead](packages/cli/assets/starter-factory/workers/lead/worker.md) files. `pi` runs these three.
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
3. Create the file `~/.config/churn/config.yaml` with the text below. If the file exists, add the indented line under its `accounts:` heading. Add the heading if it is missing.
   ```yaml
   accounts:
     personal: {}
   ```
   The `{}` means your normal Claude login. `churn onboard` adds each repository that it sets up to this file.
4. Add the three factory panels to herdr-app.
   ```sh
   sh herdr-app/install.sh
   ```
   You should see no output. That means it worked.

To run the factory that this repository already has, also add these lines to the same file, with the path of your copy. `churn onboard` refuses this repository, because it has a `.factory/` of its own and no project home.

```yaml
factories:
  - path: ~/path/to/churn
```

## Give a repository its factory

`churn onboard` puts a starter factory in a new project home, and hands in a first work order that adapts it. That order returns a patch (a file of changes) to the home for you to review and approve. Your repository is not written to. Before you start, read what the repository must be like in the [onboarding guide](docs/ONBOARDING.md#before-you-start).

1. Set up your terminal. `CHURN_HOME` is your copy of Churn, and `REPO` is the repository you are setting up. Change both paths.
   ```sh
   export CHURN_HOME=~/Desktop/SocialSystemsLab/software-factories
   export REPO=~/path/to/your-repository
   export PATH="$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"
   churn() { node "$CHURN_HOME/packages/cli/src/main.ts" "$@"; }
   ```
2. Run onboarding.
   ```sh
   churn onboard "$REPO"
   ```
   You should see a summary, which names the project home, and the question `Proceed? [y/N]`. Type `y`. At the end it prints the order id, `<id>/adapt-the-factory`. If it refuses, for example because Claude Code does not trust the repository, do what it prints.
3. Wait for the patch. You can watch the order on the [dashboard](#watch-the-work), which shows a question of it under **Needs you**. When the order is done, its patch shows under **Needs you** too, and in the roster as `homePatch`.
   ```sh
   churn roster --json
   ```
4. Approve the patch.
   ```sh
   churn home approve "$REPO"
   ```
   It shows the diff and the changed checks, then asks one question. The [onboarding guide](docs/ONBOARDING.md#onboard-the-repository) says what to check before you answer. After `y`, it applies and commits the patch in the home, runs the checks on your default branch, and approves the commit. You should see `approved` and the commit. After a failed check the commit stays unapproved: fix the cause and run the same command again. To change the patch first, follow the manual route in the [guide](docs/ONBOARDING.md#onboard-the-repository).

herdr-app's **New work order** works after the first worker or driver session starts, because that creates the installed `churn` command that herdr-app uses.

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
churn dashboard
```

It prints `http://127.0.0.1:4173/`. Open that address. If the port is in use, give another with `churn dashboard --port <n>`. Press Ctrl-C to stop it.

The dashboard only shows. To act, tell the [driver session](#drive-a-factory-from-claude-code), or run the commands that it prints.

## Drive a factory from Claude Code

A Claude Code session can hand in your work, watch it, and bring you its questions.

It needs a registered project, such as one that you set up with `churn onboard`.

1. Set up your terminal as in step 1 of [Give a repository its factory](#give-a-repository-its-factory).
2. Start the session.
   ```sh
   churn driver "$REPO"
   ```
   Without a path, it uses the repository of the current folder. It opens Claude Code in the project's main folder.
3. Tell it what you need. It starts waiting for the factory at your first message.

Claude's own arguments go after `--`:

```sh
churn driver "$REPO" -- --continue
```

Those that would change the model, prompt, settings or routing are refused. To add your own settings, see [the driver session's settings](docs/ONBOARDING.md#the-driver-sessions-settings).

Your project does not need a copy of this repository inside it. A skill that you copied to `~/.claude/skills/churn-driver` earlier still works, but it is no longer needed.

## The owner console in Pi

`churn console` opens Pi with the factory's floor in it. There you can hand in requests, answer the curator's questions and hand in drafts without a model turn of that Pi session. The Claude Code session above works as before.

1. Set up your terminal as in step 1 of [Give a repository its factory](#give-a-repository-its-factory). The repository must be registered, and `pi` must be on your `PATH`.
2. Set up the console's model access once:
   - **Personal:** sign in to `pi` in the account's `piSignInDir` ([how](docs/ONBOARDING.md#the-pi-sign-in)).
   - **Work:** set up the account's [model gateway](docs/ONBOARDING.md#work-installations-the-model-gateway).
   - **No `side`:** the console only reads. It hands in nothing and calls no model.
3. Open it in the main checkout.
   ```sh
   churn console "$REPO"
   ```
4. Type `/churn`.

Two limits to know before you use it:

- **The console is not a sandbox.** Its assistant cannot run commands or write files, but it can read outside the checkout with your permissions. A patch that you apply from it is uncommitted and has no review.
- **The factory still costs model use.** Looking at the floor makes no model call, but the curator and the workers that your requests start do.

[The owner console](docs/ONBOARDING.md#13-the-owner-console) in the onboarding guide has the controls, the limits and what to do after a refusal.

## Update Churn

Until you say otherwise, `churn` runs your copy of this repository as it is, so a pull or a landing there changes it. To run a commit that you choose instead, set up your terminal as in step 1 of [Give a repository its factory](#give-a-repository-its-factory) and run this from your copy:

```sh
churn update
```

It checks the commit at the tip of the default branch with the full test suite, backs up every database, and switches. From then on only `churn update` changes what runs, and `churn update --rollback` goes back. Read [Update Churn](docs/ONBOARDING.md#update-churn) in the onboarding guide before the first time, and [ADR 0082](docs/adr/0082-installations-run-owner-selected-releases.md) for what it costs.

## If something goes wrong

- An order marked `blocked` has stopped and shows why. Fix the cause, press **Reply**, and say what to do.
- To see why a check failed, click the failed check (✗). You should see the end of its log (the record of what it printed).

If the roster cannot open yet, use the terminal, set up as in step 1 of "Give a repository its factory":

1. Ask for the roster.
   ```sh
   churn roster --json
   ```
   You should see your orders as JSON. A blocked order has a `reason`.
2. If that does not explain it, read the file `~/.local/state/churn/projects/<id>/orders/<order>/wake.log`. It records what the foreman did.
3. Fix the cause. See "Common causes" below.
4. Write what to do next in a new text file.
5. Send it. Put the order id in place of `<order id>`, and the name of your file in place of `<file>`.
   ```sh
   churn say <order id> --text-file <file>
   ```
   You should see one line of JSON. The order starts again.

Common causes:

- **The repository is not trusted.** Run the command that the message prints, accept the trust question, and exit.
- **The account is missing from the config.** Follow the remedy that the message prints. For your normal Claude login, add `personal: {}` under `accounts`.
- **`pi` is not signed in.** Sign in to `pi`, then reply.
- **Every worker is busy.** The factory runs only a few workers at once. Wait for one to finish, then reply.

## Work on this repository

To change Churn itself, run these from the top folder of your copy:

- `npm run typecheck` checks the types of every package.
- `npm test` runs the tests of every package.
- `npm test -w @churn/wt` runs the tests of one package, here `wt`.

Results are never reused: each run does the work again. [AGENTS.md](AGENTS.md) has the rules for this repository.

## Learn more

- [docs/ONBOARDING.md](docs/ONBOARDING.md): the full onboarding guide, with options, refusals, steering and removal.
- [AGENTS.md](AGENTS.md): commands and layout.
- [docs/adr/README.md](docs/adr/README.md): decisions and words.
- [docs/plan/BACKLOG.md](docs/plan/BACKLOG.md): what is missing.
