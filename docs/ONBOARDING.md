# Onboarding: give a repository its own factory

This guide adds a factory to a repository other than this one. The factory lives in a **project home**: a Git repository of its own, outside your code. `churn onboard` creates it, and its first work order returns a patch that adapts it to the repository. The [README](../README.md) covers the machine setup.

## 1. Set up a project home

The path is: run `churn onboard`, wait for the patch, approve the patch, then hand in work.

A home is a folder, by default `~/.config/churn/homes/<id>`, with `.factory/` in it. Your `config.yaml` names it and the commit of it that you approved:

```yaml
factories:
  - path: ~/code/your-repository
    home: { path: ~/.config/churn/homes/yourid, commit: <full SHA> }
```

Churn reads the factory from that commit, never from the home's working files. A change takes effect only after you commit and approve it.

### Before you start

Finish the machine setup in the README's [Set up (once)](../README.md#set-up-once). On a personal installation, then sign in to `claude` and `pi`. A work installation signs in to neither: it uses the [model gateway](#work-installations-the-model-gateway). Onboarding does not check the `claude` sign-in. On a personal side it checks for a `pi` sign-in, and on a work side it checks the gateway settings (both below).

Pick a repository that meets all of these:

- **It belongs to this installation's side.** A work installation takes work repositories, and a personal one personal repositories.
- **It has at least one commit.**
- **Its checks pass on a clean checkout today, and its suite is short.** One landing runs at a time, and each runs the full suite.
- **It is on its default branch.** The factory merges only into the default branch.
- **It has no `.factory/`.** One that has a factory already moves it into a home (section 4).

### The side of the installation

An installation declares whether it is for work or for personal use, in `~/.config/churn/config.yaml`. A repository cannot declare it. A file before onboarding:

```yaml
side: personal
accounts:
  personal:
    piSignInDir: ~/.pi/churn-personal
trees:
  - path: ~/code
    accounts: [personal]
```

With a `side`, Churn runs a repository only when both hold:

- **It is registered**, under `factories:`, by the path of its main checkout. Onboarding adds it.
- **Its account may run in it.** The account is the one that the factory's approved `factory.yaml` names. The `trees:` entry with the longest matching path decides, and everything outside all trees is denied. A tree must hold the **parent folder** of its repositories, because worktrees are made beside each checkout.

The same applies to your checkout of Churn if it runs its own factory.

### The `pi` sign-in

This applies to personal installations. The foreman, curator and lead run on `pi`. With `side: personal`, they use the sign-in in the account's `piSignInDir`, and no run starts without one. To sign in there:

```sh
PI_CODING_AGENT_DIR=~/.pi/churn-personal pi
```

Then type `/login`, and `/exit` when you are done. **Check which login the folder holds.** Churn cannot tell: it sees only that the folder has a non-empty `auth.json`, so a work folder can hold a personal login. The same is true of the Claude sign-in that the account uses.

### Work installations: the model gateway

With `side: work`, Claude Code and `pi` start models only through the account's gateway ([ADR 0071](adr/0071-work-installations-use-the-model-gateway.md), proposed). There is no fallback to a subscription or a sign-in. An example, in which every address, model and command is made up:

```yaml
side: work
accounts:
  work:
    env:
      ANTHROPIC_BASE_URL: https://gateway.example
    secretEnv:
      ANTHROPIC_AUTH_TOKEN: work-gateway
    piSignInDir: ~/.pi/churn-work
    piModels:
      default: anthropic/example-model
      # curator, foreman and lead may each name another.
secrets:
  work-gateway:
    command: [example-vault, read, work-gateway-token]
trees:
  - path: ~/work
    accounts: [work]
```

And `~/.pi/churn-work/models.json`:

```json
{
  "providers": {
    "anthropic": {
      "baseUrl": "https://gateway.example",
      "models": [{ "id": "example-model" }]
    }
  }
}
```

- **The address** is an `http` or `https` URL in `env`, with no user, password, query or fragment. `baseUrl` must be the same address. The case of the host, a default port and a trailing slash do not matter.
- **The token** comes from the secret that `secretEnv.ANTHROPIC_AUTH_TOKEN` names, or else `ANTHROPIC_API_KEY`. The other one is never tried. Either way the agent gets it as `ANTHROPIC_AUTH_TOKEN`. A command has one minute, and its output is not shown.
- **`models.json` must be plain JSON**, without comments or trailing commas, and so must a `settings.json` beside it.
- **`anthropic` is the only provider in `models.json`.** Any other is refused, because `pi` could find a model there too.
- **`pi` needs only `baseUrl`,** and sends the token as a bearer credential by itself. List your models in `models` too, without `anthropic/`: if another provider that is built into `pi` has a model of the same whole name, an unlisted one fails with `No matching provider is authenticated`, and nothing is sent. Churn does not check the list. The entry may also hold `"api": "anthropic-messages"`, and `"apiKey": "$ANTHROPIC_AUTH_TOKEN"` together with `"authHeader": true`. One of these last two without the other is refused, and so is the name without its `$`, which `pi` would send as the token.
- **Nothing else in these two files may set the route or a credential.** In the `anthropic` entry and in `settings.json`, a setting whose name holds `url`, `key`, `secret`, `header`, `auth`, `proxy`, `endpoint` or `command` is refused unless it is `true` or `false`.
- **Every `pi` model is an `anthropic/<id>`.** Onboarding writes `piModels` into the starter's curator, foreman and lead. A home that is registered already keeps the models of its own `worker.md` files.
- **Claude workers keep their model names**, such as `sonnet` and `opus`. The gateway must serve them, which Churn does not check.
- **No `auth.json` is needed or read.** Each `pi` run gets a new directory with links to `models.json` and `settings.json` only.

`churn reconcile` and the dashboard name each account of a work installation that is not ready.

### What a side changes for workers

A worker, and a check that it asks for, does not inherit `GH_TOKEN`, `SSH_AUTH_SOCK` or `PI_CODING_AGENT_DIR`. An account that sets one of them in `env` or `secretEnv` still gives it to its agents. So a worker cannot use your SSH agent, for a fetch, a push or an SSH commit signature. GPG signing is not affected: `gpg` finds its agent under your home directory, so a worker can still reach it. Signed-in tools and key files under your home directory stay usable too.

On every installation, with a side or not, the factory's `churn` command keeps the `hc` session that the factory was started with, whatever its caller has set.

### MCP servers for an account's workers

You can give the Claude Code workers of an account MCP servers, in every project of that account. This is optional, and Churn configures none. Every name and value here is made up:

```yaml
accounts:
  personal:
    mcpServers:
      example-docs:
        url: https://mcp.example.invalid/mcp
        tools: [search, read-page]
      example-local:
        command: example-mcp
        args: [--read-only]
        tools: [lookup]
```

- **Transports:** `command` with `args` and `env`, or a streamable HTTP `url` with `headers`. `tools` is required, and `[]` allows none.
- **Names** of servers and tools are letters, digits, `-` and single `_` between them. No patterns.
- **Who gets them:** every Claude Code worker of that account, from its next attempt. Not `pi` roles, the driver session, checks or another account. Your own Claude Code setup is still not loaded ([ADR 0074](adr/0074-account-mcp-servers-for-claude-code-workers.md), proposed, which would update the isolation rule of [ADR 0019](adr/0019-roles-render-to-isolated-launches.md)).
- **The project wins:** a server of the same name from `factory.yaml`, `workerDefaults` or the role replaces the account's, with only the project's own allow rules. `mcpServers: {}` on a role does not remove an account's server; a deny rule in the role refuses its tools.
- **The limit of the list:** in a role with `unlisted: deny`, a tool with no matching allow rule is refused; in any other mode it is handled as any other unlisted tool of that role, and Churn adds nothing to stop it. Configure only a server whose every tool you accept.
- **Where queries go:** a remote server gets them directly, and they can hold project information. On a work installation they do not pass the model gateway, so list only servers that your company allows.
- **No credentials** in `headers`, `env` or the URL: they are plain text and are copied into each attempt's files. Churn does not expand `${NAME}`, and whether Claude Code does in this file is not settled, so do not rely on it.
- **A local server** inherits the worker's environment, secrets included.

### The driver session's settings

`churn driver [<repo>] [-- <claude args...>]` starts your own Claude Code session in the main checkout of a registered project, also on an installation without a side ([ADR 0072](adr/0072-start-a-claude-code-driver-session.md), proposed). It runs on the account that the factory names. Unlike a worker, it keeps `GH_TOKEN`, `SSH_AUTH_SOCK` and `PI_CODING_AGENT_DIR`. You can add to it in `config.yaml`. Every name and value here is made up:

```yaml
driver:
  model: example-model
  settings:
    statusLine: { type: command, command: ~/bin/example-status }
  env:
    EXAMPLE_TOOL_HOME: ~/example-tool   # as written: Churn does not expand ~
accounts:
  personal:
    dropEnv: [EXAMPLE_TOKEN, "EXAMPLE_GATEWAY_*"]
```

- **The model** is `driver.model`. Without it, it is `opus` on a work installation and `fable` otherwise. On a work installation, the gateway must serve it.
- **`driver.settings`** are Claude Code settings, which Churn merges with its own. A `statusLine` has `type: command` and a `command`. Each entry of `hooks` is a list, and your hooks run beside Churn's `SessionStart` hook.
- **`driver.settings` refuses** what Churn or the account owns. Case and punctuation in a key's name are ignored. At the top level it refuses `agent`, `claudeMd` and `env`, and any key whose name holds `model`, `fastMode`, `outputStyle`, `systemPrompt`, `helper`, `auth`, `login`, `signIn`, `idp`, `provider`, `gateway`, `wrapper`, `credentialExport`, `disableAllHooks` or `managedHooksOnly`. At any depth it refuses the keys `model`, `env`, `outputStyle`, `systemPrompt`, `appendSystemPrompt`, `apiKeyHelper` and `disableAllHooks`.
- **`driver.env`** is plain text for the driver session only, never a worker or a check. Put no credential in it. It replaces a plain value of the account's `env`, and the account's `secretEnv` replaces it.
- **`driver.env` refuses** `ANTHROPIC_*`, `HC_SESSION`, `PATH`, `HOME`, `CHURN_*` except `CHURN_DRIVER_*`, `CLAUDE_CONFIG_DIR`, names that start with `CLAUDE_CODE_OAUTH_`, `CLAUDE_CODE_USE_`, `CLAUDE_CODE_SKIP_`, `CLAUDE_CODE_API_KEY_` or `CLAUDE_CODE_PROVIDER_`, and `CLAUDE_CODE_SIMPLE`, `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT`, `CLAUDE_CODE_SAFE_MODE` and `CLAUDE_CODE_PROCESS_WRAPPER`.
- **`dropEnv`** names variables, or prefixes that end in `*`, that are not inherited by the driver session, by the account's workers, or by the checks that they ask for. It does not apply to the checks of a merge. It applies before the account's own values, so `env` and `secretEnv` can set a dropped name again for a session, and a secret can still read a dropped variable. Outside a work installation, workers and the checks that they ask for never inherit `OPENAI_*` or `CODEX_*`, whether `dropEnv` names them or not ([ADR 0118](adr/0118-stage-codex-worker-rollout.md), proposed).
- **`dropEnv` cannot list** `HC_SESSION`, `PATH`, `HOME` or a `CHURN_*` name, nor a prefix that could match one, such as `H*` or `C*`.

**One limit on a work installation:** your own Claude settings files still load in the driver session. Churn pins the gateway address above them, but it does not search them for an `apiKeyHelper` or a `CLAUDE_CODE_USE_*`.

### MCP servers and skills for one project's driver

A project's entry under `factories:` can give that project's driver session MCP servers and skills of its own ([ADR 0156](adr/0156-declare-project-driver-servers-and-skills.md), proposed). Every name and value here is made up:

```yaml
factories:
  - path: ~/code/your-repository
    driver:
      mcpServers:
        example-docs:
          url: https://mcp.example.invalid/mcp
          tools: [search, read-page]
        example-local:
          command: example-mcp
          args: [--read-only]
          tools: []
      skills:
        - ~/example-skills/release-notes
        - skills/triage   # from the folder of config.yaml
```

- **Servers** have the shape of an [account's servers](#mcp-servers-for-an-accounts-workers): the same transports and names, and `tools` is required. The name `churn` is reserved.
- **Skills** are folders, each with a readable `SKILL.md`, and with a folder name of its own within the project. A path may be absolute, start with `~/`, or be relative to the folder of `config.yaml`.
- **Who gets them:** only the driver session of this project, from its next launch. Not its workers, checks or owner console, and not another project. Churn installs and fetches nothing, and writes nothing to harness or repository settings. A checkout that declares these must have one entry.
- **Values are plain text** in `config.yaml` and in the harness's process arguments, which other local processes can see. Churn does not expand `${NAME}`.
- **Claude Code** gets the servers beside `churn`, an exact allow rule for each listed tool, and a copy of each skill, as `project:<folder name>`, in a plugin outside the checkout.
- **Codex** gets the servers under its normal permissions: no tool is pre-approved. It cannot load the skills. At launch, one notice names the servers that list tools, and the skills that are left out. Use a server name that your Codex home does not already use, because Codex merges the two.
- **A missing `SKILL.md` stops the whole config from loading,** so the commands of every project refuse until it is fixed.

### Without a side

An installation without `side` works as before: a repository needs no registration, any account may run outside all trees, `pi` uses the sign-in in `~/.pi/agent`, and workers inherit the three variables. A successful command of yours prints one warning on stderr, which the dashboard shows too:

```
No side is declared in <config.yaml>, so every repository outside the trees is admitted: set `side: work` or `side: personal` (docs/ONBOARDING.md)
```

A side guards against mistakes. It does not isolate one side from the other: see [the rollout notes](plan/profiles-rollout.md).

### The shell

In the commands, `CHURN_HOME` is your checkout of Churn and `REPO` is the repository you are onboarding. `CHURN_HOME` is not a project home. Run this in the terminal you use:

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

### Onboard the repository

1. **Run `churn onboard`.**
   ```sh
   churn onboard "$REPO"
   ```
   On an installation that declares no side, run this in a terminal and it asks first:

   ```
   Side of this installation (work or personal, or empty to go on without one):
   ```

   Answer `work`, `personal`, or press Enter to go on without a side. Any other answer is refused, and the end of the input changes nothing. It does not ask when you give `--side` or `--yes`, when the config already has a side, or when nothing is left to do. A side needs its `trees:` entry first, and its `pi` sign-in or, for work, its gateway settings.

   The side question appears only in a terminal. With other input, such as a pipe or a script, onboarding goes on without a side and prints the warning, unless you give `--side` or the config has a side. Piped input still answers `Proceed? [y/N]`, and `--yes` skips it.

   Then you see a summary and `Proceed? [y/N]`. After `y`, it creates the home with a starter factory, commits it there, declares the side if you chose one, registers the home with that commit as approved, and hands in a planned work order. At the end it prints the order id, `<id>/adapt-the-factory`. Your code repository is not written to, and nothing is pushed.

   When the side is new, the summary also names each registered repository that it would refuse, as an advisory. It may also carry an advisory about commit signing or git hooks. Onboarding disables neither, and the commit stops after two minutes, so a prompt for a passphrase or a slow hook can fail it.
2. **Wait for the patch.** In a second terminal, set up as above, run `churn dashboard` and open the address that it prints, `http://127.0.0.1:4173/`. If the port is in use, add `--port <n>`. Press Ctrl-C to stop it. The dashboard only shows: you act through the driver session or the commands that it prints. The starter's checks are placeholders that prove nothing, so finish these steps before you submit other work. If the order blocks with a question (`needs_input`), write the answer in a file and run:
   ```sh
   churn say <id>/adapt-the-factory --text-file <file>
   ```
   When the order is done, the dashboard lists its patch under **Needs you**, with the command of the next step, and `churn roster --json` shows its `homePatch`.
3. **Approve the patch.**
   ```sh
   churn home approve "$REPO"
   ```
   It shows the patch's diff and the checks that it changes, then asks one question. Before you answer, check these:
   - The check commands and their `inheritEnv`. They run as you, with [a short environment](#what-a-check-can-see).
   - The evidence for each choice, in the implementer's summary.
   - The protected paths.
   - The id, account, target, merge policy, roles and blueprint are unchanged.

   After `y`, it applies the patch, commits it in the home, runs the checks on your default branch, in a temporary worktree beside the checkout, and approves the commit. After a failed check the commit stays in the home and is not approved: fix the cause and run the same command again.

   To change the patch first, do the steps yourself. `homePatch` shows the command that applies it. Edit the files after it, then commit and approve:
   ```sh
   git -C '<home>' apply --index '<patch>'
   git -C '<home>' add -A
   git -C '<home>' commit -m "adapt the factory"
   churn home approve "$REPO"
   ```
4. **Hand in work.** Open **New work order** in herdr-app, or write what you want in a file and send it to the curator:
   ```sh
   churn curate new --repo "$REPO" --text-file <file>
   ```
   Add `--external` for text that you did not write, such as text that a model wrote or changed. Every draft of it waits for your **Hand in**. `churn curate list --json` shows the curator's questions and drafts. Answer with `churn curate answer <request id> --text-file <file>`, and hand in a waiting draft with `churn curate hand-in <request id>`. A factory with lanes never hands in a draft by itself: Hand in takes the lane that the draft proposes, or the one that you give with `--lane <id>`. For the lanes of this repository's factory, see [Ask for a lane](#ask-for-a-lane).

   You can also import an entry from a committed backlog. For example, in this repository:
   ```sh
   churn curate backlog list
   churn curate backlog import product:other-sources-of-work
   ```
   Both commands default to `docs/plan/BACKLOG.md`; use `--file <path>` for another literal repository-relative path. Each invocation reads the main checkout's committed HEAD offline, ignoring uncommitted edits. Import resolves the reference again at its own invocation, so a change committed after `list` can change what it selects or make it unavailable.

   The backlog uses `##` section headings, optional `###` grouping headings, and numbered entries such as `1. **Title.** Description`, with optional indented continuation lines. An entry ends at the next nonblank, unindented line; blank lines within indented continuations are preserved, and trailing blank lines are omitted. Introductions and sections without entries are allowed. References have the form `<section-slug>:<title-slug>`: lowercase the section heading and bold title, replace each run of characters outside ASCII `a`–`z` and `0`–`9` with a hyphen, then trim leading and trailing hyphens. Inline Markdown contributes its text and punctuation to that rule. Empty components and duplicate references are rejected.

   Import stores the exact entry Markdown alongside its immutable source path, reference and full commit ID as an external request. It starts the usual curator, which may use its configured model and credentials. Every resulting draft waits for your explicit Hand in.

   Or run `churn driver "$REPO"`, a Claude Code session in the main checkout that does these steps with you: see [Drive a factory from Claude Code](../README.md#drive-a-factory-from-claude-code).

## 2. How work lands

An ordinary approved order that passes every declared check lands automatically on your local default branch, with no question to you. A change to a protected path waits for you: read the diff with the command in the order's reason, then run `churn merge <order id>`. Nothing is pushed. The starter's `merge.policy` is `auto`, and only you decide whether to change it.

To confirm a landing, look for `merged` in the roster, and for the commits on your default branch:

```sh
git -C "$REPO" log --oneline -3
```

### What a check can see

A check gets a short environment, not yours ([ADR 0095](adr/0095-limit-check-environments-and-order-worktree-hooks.md), proposed). A check that needs another variable names it in `inheritEnv` in `factory.yaml`, factory-wide or in a lane:

```yaml
x-churn:
  checks:
    install:
      run: npm ci
      inheritEnv: [NPM_TOKEN]
```

The list holds names, never values. Every check inherits these, and its own names:

- `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TMP`, `TEMP`, `TERM`, `COLORTERM`, `LANG`, `LANGUAGE`, `LC_ALL`
- `LC_ADDRESS`, `LC_COLLATE`, `LC_CTYPE`, `LC_IDENTIFICATION`, `LC_MEASUREMENT`, `LC_MESSAGES`, `LC_MONETARY`, `LC_NAME`, `LC_NUMERIC`, `LC_PAPER`, `LC_TELEPHONE`, `LC_TIME`

A variable that is absent where the check is started stays absent. For a check that a worker asks for, the account's [`dropEnv` and secrets](#the-driver-sessions-settings) are still left out, also when `inheritEnv` names one. So are `OPENAI_*` and `CODEX_*` outside a work installation ([ADR 0118](adr/0118-stage-codex-worker-rollout.md), proposed). The factory also sets variables of its own, such as `CHURN_CHECK`.

A check that fails or times out ends its log with:

```
churn: a check gets only a short environment. If this command needs another variable, name it in the check's `inheritEnv` in factory.yaml. The failure may have another cause.
```

Read the rest of the log first. If the command needs a variable, add its name to that check's `inheritEnv`.

**After an upgrade of Churn,** run `churn update` first if you have a runtime release, because an older runtime refuses the new key. Then declare the names, and land that change with your own `churn merge`, or with `churn home approve` for a project home.

### ADR numbers

Orders that run at the same time tend to number their ADRs alike. A factory can have Hand in give each order its own numbers ([ADR 0098](adr/0098-reserve-adr-numbers-at-hand-in.md), proposed). In `factory.yaml`:

```yaml
x-churn:
  adrNumbering:
    directory: docs/adr
    filenamePattern: '^(\d{4})-.+\.md$'
```

`directory` is a path from the repository root. `filenamePattern` is a regular expression for an ADR's file name, with one capture group, the number.

An order whose draft needs ADRs then gets one number for each, above those on the default branch and those already given. Its planner's and implementer's briefs name the numbers. A cancelled order's numbers are not given again. Without the key, nothing is reserved.

**To turn it on,** run `churn update` first if you have a runtime release, because an older runtime refuses the key. Then land the key with your own `churn merge`, or with `churn home approve` for a project home. Churn's own factory declares it.

### Worker check-ins

A factory can set `x-churn.commandCheckInMinutes` to a positive finite number of minutes to give workers an advisory when an explicit worker check command runs long ([ADR 0123](adr/0123-worker-command-check-ins.md), proposed). Omit it to disable check-ins. Each attempt snapshots the value from its resolved factory definition, including its pinned home and lane.

The clock measures command execution only, after any test-line wait and execution gate. Each executing command can produce one notice; a reused proof or empty selection runs no command and produces none. Claude Code receives a chat message naming the check and asking the worker to see whether it is hung. For Codex, `churn_check` returns a still-running notice; repeat the call with the same check and ordered filename arguments to retrieve the original result. The notice is advisory: only the eventual check verdict can supply proof under the existing rules.

### Layered checks

A factory can leave its slow checks out of ordinary merges ([ADR 0084](adr/0084-layered-checks.md), proposed). With `x-churn.layeredChecks.enabled: true`, each check declares a `level`: `station`, `merge` or `full`. The starter declares the switch as `false`, and then every merge runs every check.

**What an ordinary merge then no longer proves:** any whole check of level `full`. Of one with `runFiles`, it still runs the files that the landing adds or changes ([ADR 0094](adr/0094-run-changed-full-check-files-before-landing.md), proposed). A change can land and break the rest. A full run after every few landings finds that, and drafts a repair ([ADR 0085](adr/0085-periodic-full-checks-and-integration-repairs.md), proposed).

| Runs | Checks | What it decides |
|---|---|---|
| Station diagnostics | the typecheck, and the test files that the worker's role may run | whether the worker's work goes on; they land nothing by themselves |
| Merge gate | every declared check of level `station` and `merge`, and the changed files of each `full` check with `runFiles`; every level at your merge of a change to the switch, a level or a check | whether the commit lands |
| Full run | every declared check, of every level, on one exact commit | Last pass, Failing since and the repair draft |
| `churn update` | every declared check on the exact release candidate | whether the runtime switches to it: it does not on a failure |

`churn update` is Churn's own deploy step. Other projects have none.

#### Turn layered checks on or off

To turn them on, the factory also needs a lane `integration` whose build stage uses the role `integration`, or it does not load. This repository's `.factory/factory.yaml` and `.factory/workers/integration/worker.md` show both. `x-churn.layeredChecks.fullEveryMerges` sets how many landings make a full run due: a positive integer, 10 if you leave it out. Your runtime must know these keys before it can merge the change.

To turn them off, set `enabled: false`. When Churn next sees that, such as at the next landing, it forgets the commit that the project opted in at, the count of landings and the open failing period. Turned on again, it starts anew.

#### Full runs

Only Churn's own landings that move the default branch count, from the opt-in on. Slices that land on a feature branch, merges that change nothing or fail, and commits made outside Churn do not. A full run holds up no landing: it takes no turn in the test line and no landing lock. Each project has one run at a time.

**The check turn** ([ADR 0109](adr/0109-serialize-release-and-periodic-checks.md), proposed). A periodic run and the checks of a `churn update` of the same project, in one state folder, do not run at the same time. This concerns only the source project of your runtime release. Landings and `churn full-check` do not take this turn. A periodic run that waits says so in `full-checks/run.log`, in the project's state folder, and its wait counts toward no check's time limit. While it waits for update checks, `churn roster --json` gives the project's `fullChecks` entry `waitingRun`, the full SHA of its commit, and the roster mod adds the line `Full run of <7 digits>: waiting for update checks`. Both go away when the wait ends. Last pass and Failing since stay as they were. The dashboard does not show the wait.

You can also run one yourself, for example before you release what has landed:

```sh
churn full-check <commit>
```

It takes a commit or a branch of the repository that you are in, runs every check in a copy of its own, and prints each verdict and log. With the switch on, the result is recorded; a commit that is not on the default branch, or is older than the opt-in or the newest judged commit, changes no status. It never uses up the counted landings, and it is refused while another run of the project is under way. It lets nothing land: a change of the switch, a level or a check still needs your merge.

**Last pass** is the newest commit of the default branch that passed a full run. **Failing since** is the first commit that failed one since then. The failing range runs from the last pass, or else the commit that the project opted in at, to that commit. `churn roster --json` (`fullChecks`), the roster mod and the dashboard's **Full checks** show the first two; the dashboard also shows the range.

A check that a signal ended or that could not start, and a run whose checks changed the copy, give no verdict. So a check whose command is missing opens no failing period, and only the run's log says so.

#### Repair a failure

Each failing period gets one draft, in the lane `integration`, with the failed checks, the range and excerpts of their logs. Nothing starts until you hand it in:

```sh
churn curate hand-in <request id>
```

`churn curate list --json` shows the request id. The draft keeps its lane, so another `--lane` is refused. If the factory no longer has the lane `integration`, the draft stays listed and Hand in is refused. A later full pass ends the failing period and leaves the draft as it is.

#### Turn them on for Churn's own factory

The order that turns them on also brings the code that reads the new keys, and your runtime must know the keys before it can merge that order. Run these in a terminal of your own, in `$CHURN_HOME`, with `<order>` the order's name:

1. **Finish or cancel the open orders whose tasks name a check that goes away,** such as `test`. Their merges would refuse it.
2. **Take the commit before the switch.** Find the enabling commit, the newest on the order's branch that changes the factory:

   ```sh
   git log -1 --oneline churn/<order> -- .factory/factory.yaml
   ```

   A rebase changes SHAs, so look it up each time. Check with `git show <sha>` that it sets `layeredChecks`. Its parent knows the new keys and does not use them:

   ```sh
   churn update --commit <sha>~1
   ```

   It runs every check of that commit, and it refuses while anything runs. If this is the installation's first update, run it from the main checkout.
3. **If a check fails there because a later commit fixed it,** take the tip of the branch with the enabling commit reverted instead:

   ```sh
   git worktree add --detach /tmp/churn-without-layers churn/<order>
   git -C /tmp/churn-without-layers revert --no-edit <sha>
   churn update --commit "$(git -C /tmp/churn-without-layers rev-parse HEAD)"
   git worktree remove /tmp/churn-without-layers
   ```
4. **Merge the order, then update:**

   ```sh
   churn merge <order id>
   churn update
   ```

## 3. Change the factory later

To add, change or remove a lane, you can [ask the curator for it](#ask-for-a-lane). To write it by hand, follow [How to write a lane](../packages/cli/assets/write-lane.md) and these steps:

1. Edit the files in the home, and commit them there.
2. Run `churn home approve "$REPO"`. Without `--commit` it takes the home's newest commit. When the home is clean and at the approved commit, it offers a finished patch instead. With `--yes`, give `--commit` the full SHA that you reviewed; a patch cannot be approved with `--yes`.

Open orders keep the commit that they were made with for their foreman and workers. Their merge uses the newly approved one: its checks, protected paths, policy and account.

No single step lands in both repositories. When a change needs both, **stage** it:

1. Land code that works with both the old and the new factory.
2. Approve the new commit of the home.
3. Land the rest.

## 4. Move a factory into a home

For a repository that has its factory in `.factory/`:

```sh
churn home migrate "$REPO"
```

It refuses while the repository has an open or blocked order, or anything running. It copies, from what is committed on the default branch, `.factory/` and the guidance and hook files that the factory's roles name, into a new home with one commit, and registers it. `--home <path>` picks the folder. No check runs.

From then on, the factory reads the home's copies. An edit to a copied file in the code repository does not reach the workers.

**The old `.factory/` stays in the checkout and is ignored.** `churn roster` and the dashboard warn about it:

```
<repo>: the .factory/ on <branch> is ignored; the factory is read from the project home <home>
```

Removing it is up to you, as a commit of your own.

## 5. Move a checkout or a home

Your `config.yaml` names both folders, so tell it when one moves. For a moved home:

```sh
churn home relink "$REPO" --home <new home>
```

For a moved checkout, run it on the new path. The old path must be gone, and it must have no unfinished orders:

```sh
churn home relink <new checkout> --from <old checkout>
```

Then accept Claude Code's trust question with `cd <checkout> && claude`, and run `git -C <checkout> worktree repair`.

## 6. Roll out and undo

A newer Churn can change every `churn.sqlite`, and older code refuses the changed database, so a plain Git revert is not enough. With a runtime release, `churn update` backs up each database before it switches. Without one, hold new work, wait until nothing runs, and back up each database with SQLite's backup, not a file copy, before you pull.

### Update Churn

A **runtime release** is a checked copy of one Churn commit ([ADR 0082](adr/0082-installations-run-owner-selected-releases.md)). Until you take one, `churn` runs your checkout of Churn as it is. After that, a pull or a landing in the checkout changes nothing: only `churn update` does. Run it in a terminal of your own, not in a worker, a check, a driver session or the owner console.

**The first update.**

1. Pull your checkout of Churn, so that it has this command and the local release tags you want to use.
2. Stop everything that runs older Churn code and could start work: driver sessions, the owner console, the dashboard, herdr-app's factory panels, and any other checkout of Churn that uses this state.
3. Run it from the checkout, which must be the main checkout and not a linked worktree:

   ```sh
   cd "$CHURN_HOME" && churn update
   ```

The checkout becomes the **source**. The update selects the highest stable version tag reachable from its local default branch, installs a copy of that commit, runs every check of that commit in full, backs up the databases, and switches. It prints `left the source checkout, took <commit>`. It takes as long as a full install and test suite. If the checkout has no reachable stable tag, bootstrap from the main checkout with `churn update --commit <rev>`, for example `churn update --commit refs/heads/main` when `main` is its default branch.

**Cut a release** in a terminal of your own, from the source main checkout:

```sh
churn release cut v1.0.0
```

Choose a canonical `vMAJOR.MINOR.PATCH` version higher than every stable tag reachable from the local default branch. The command pins that branch's commit and creates a local annotated tag after confirmation; it does not push it. The first tag is a baseline: its notes say `There is no earlier release range`. Later tags list recorded default-branch landings since the previous version, grouped by feature and with reserved ADR numbers. For each entry, classify any combination of `definition`, `database` and `output` compatibility changes, or answer `none`. Review the annotation and confirm to create the tag; cancel or decline to leave it unchanged. Lightweight stable tags also count for version selection, but have no notes.

**Later updates** work from any folder. Update fetches nothing, so bring the desired commits and tags into the source first.

```sh
churn update --preview
churn update
churn update --commit <rev> --preview
churn update --commit <rev>
```

Plain update chooses the highest numeric stable tag reachable from the local default-branch tip, which can be earlier than that tip. The command prints `candidate <version> <commit>` and any tag notes before proceeding. Preview prints the same candidate and notes without installing, checking, switching or recording a version. It cannot be combined with rollback or backup restore.

With a runtime already selected, plain update switches only to a descendant of its commit ([ADR 0144](adr/0144-keep-plain-runtime-updates-forward-only.md)). If the candidate is an ancestor, Churn reports that the installation is ahead of the newest version and succeeds without switching. If the histories have diverged, it refuses and suggests `--commit <rev>`. It does not try a lower version. Use `--commit` to select a different commit explicitly, including an older or diverged one; the first update also has no ancestry restriction.

If the candidate is already selected and that exact installed copy has no recorded version, a real update records its stable version once without preparing or switching a runtime. A later tag on the same commit does not replace that version, and another installed copy of the commit keeps its own metadata. `churn releases` shows the recorded version.

`--commit` takes a commit, branch or tag of the source. If that commit has a stable tag, the candidate shows it; when several match, an explicitly named stable tag wins, otherwise the highest version does. A commit without a matching stable tag is shown as `unversioned`. Uncommitted changes are never taken. An update that prepares a new runtime runs every check declared by its candidate, even for an explicit or unversioned commit.

**An update can wait** ([ADR 0109](adr/0109-serialize-release-and-periodic-checks.md), proposed). Active work still refuses it first, with `<operation> <id> of project <project> is active`. A periodic full run of the source project is not such work: the update installs its copy, and then, before its first check, prints this and waits for the whole run:

```
waiting for the project's periodic full run of <sha> (process <pid>) to end
```

It waits for another update's checks in the same way. Press Ctrl-C to stop waiting: the copy is removed, its logs stay, and the release and databases are as they were. Work that starts during the wait makes the switch refuse after the checks.

If the earlier holder was killed, its checks may still run. The next one ends them, and prints `waiting for the process group <group> of an earlier check to end`. A group whose first process has ended gets no signal. If that line stays, look at what runs in the group, and end it yourself with `kill -- -<group>`.

**Roll back** to the release that you left:

```sh
churn update --rollback
```

A rollback selects the previous installed runtime copy; Git history and work stay in place. A second rollback goes forward again. If the previous release cannot open some database, because the current one migrated it, the command names the databases and the time of the backup, and changes nothing. To put them back as they were:

```sh
churn update --rollback --restore-backup
```

**A restore loses every database record written since that time:** orders, tasks, attempts, requests and the outbox of the restored databases. Git commits, branches, worktrees and order folders stay as they are, so some of that work may have no record. Databases that the previous release can open are not touched. The discarded records stay in a new backup set.

**After a switch,** restart what keeps running: each driver session, the owner console and the dashboard. They go on with the code that they started with.

**Two installations,** each with its own `CHURN_STATE_DIR` and `CHURN_CONFIG_DIR`, select their releases apart, even from one source. Set both variables and update each one. Its first update runs from the checkout, as above.

**What runs now.** `churn roster --json` has `release` with `commit`, `takenAt` and `ahead`, and the dashboard shows the same under **Runtime release**. `ahead` is how many commits the source's default branch has that the release lacks. It is `null` when the source cannot tell. Without a runtime release there is no `release` field.

Run `churn releases` to list installed copies that are still present. Each line shows its version or `unversioned`, commit, copy ID and selection time; `*` marks the exact current copy. Older selections without stored version metadata remain usable as unversioned. For legacy selections, the current and previous copies are listed, but older folders that had already fallen out of the selection have no installation record and are not listed.

**A landing that needs a newer release** ([ADR 0106](adr/0106-pause-starts-until-a-compatible-runtime-is-selected.md)). This concerns only the source checkout of your release: a change of Churn can use a factory key that the release does not know. The foreman does not merge such a change and hands it to you. Your `churn merge` installs a copy of the commit, has the copy read its own definition, runs every check that it declares or removes, and lands it. It waits, and then says on stderr and in the order's `merge.log` that the release cannot read the commit. Until you run `churn update`, nothing new starts in that project: queued tasks and unhandled events stay, and no attempt is counted. A merge of that project that was already in line blocks its order: run `churn merge <id>` again after the update. Meanwhile `churn roster --json` gives the project's entry `pendingRuntimeUpdate`, with the `commit`, the `reason` and the `nextStep`, even when it has no order. `churn reconcile` and `churn roster` end the wait once the selected release can read the commit, and then start what it held back. After a compatible `churn update` you need no other command: the update has the selected release reconcile, and says whether each waiting project goes on or still waits, and why. If that reconcile fails, the update still succeeds and tells you to run `churn reconcile`. The dashboard lists a waiting project first under **Needs you**, with the commit, the reason and `churn update`. It only shows the wait and never ends it.

**Where things are,** under the state folder, `~/.local/state/churn` unless `CHURN_STATE_DIR` says otherwise:

| What | Where |
|---|---|
| The selection | `releases/current.json` |
| A release | `releases/<commit>-<random>/runtime` |
| Its install and check logs | `releases/<commit>-<random>/logs/` |
| A backup set | `releases/backups/<id>/` |

Nothing deletes old releases or backups. A client that started earlier may still use an old release, so remove one only when you know that none does, and never the current or the previous one.

**Refusals.** A refused update or rollback says `The runtime release is unchanged` when it is.

| Refusal | Remedy |
|---|---|
| `` `churn update` is the owner's: … (<variable> is set) `` | Run it in your own terminal. |
| `… is not a main checkout: run this from the Churn in <path>` or `<dir> is not in the main checkout: run it in <path>` | For the first update, run it in that folder. |
| `the source of Churn, <path>, is not the top of a Git main checkout` | Put the checkout back at that path. No command changes the source; it is `source` in `releases/current.json`. |
| `the default branch of <source> is not known: give --commit <rev>` | Give the commit. |
| `no stable release tag is reachable from the default branch; give --commit <rev>` | Cut a release in the source main checkout, or select a source revision explicitly with `--commit <rev>`. |
| `<source> has no commit <rev>` | Fetch it into the source, or give another. |
| `<operation> <id> of project <project> is active` | Wait for it, or stop it. If nothing runs it, `churn reconcile` settles it. |
| `another churn command is running; try again` or `an update is switching the runtime release; try again` | Try again when it has ended. |
| `check <name> failed, log <path>` or `check <name> timed out, …` | Read the log. Fix the commit or your machine, and update again. `npm ci` is reported the same way. |
| `commit <sha> cannot be a release: …`, `… declares no check …` or `invalid factory definition at <sha>`, where the commit's own loader rejects it too | Take another commit. |
| `the checks changed the copy of <sha>, …` | A check writes to the checkout. Fix it in the source. |
| `commit <sha> cannot open <database>, …` | The commit is older than your data, or its migrations differ. Take a newer one, or use `churn update --rollback`. |
| `cannot back up <database>: …` | Fix what it reports, such as a full disk or a damaged database. |
| `another update ran meanwhile, …` | Run it again. |
| `there is no previous release to roll back to` | The first release has none. |
| `the previous Churn release, commit <sha>, is missing from <path>` | Make it again in that folder, as below, or keep the current release. |
| `commit <sha> cannot open <databases>. …` | Keep the current release, or add `--restore-backup` and accept the loss. |
| `the backup <path> has no copy of <database>` | The database was made since the update, and is never deleted. Keep the current release. |
| `the copy of <database>, <file>, is missing or altered`, `there is no backup of …` or `… cannot open the copy of …` | Put the backup file back as it was, or keep the current release. |
| `a rollback has not finished …` | Fix what stopped it, then run `churn update --rollback --restore-backup`. Until then every command but `update` is refused. |

**A broken or missing release** stops every command, `update` too, with a message such as `the selected Churn release, commit <sha>, is missing from <path>`. Repair it in that folder. To make it again:

```sh
git init <path>
git -C <path> fetch <source> <sha>
git -C <path> checkout --detach <sha>
cd <path> && npm ci
```

### Undo a project home

To undo a home for one repository:

1. Finish or cancel its orders.
2. Remove `home:` from its entry in `config.yaml`. The checkout's own `.factory/` is read again, so it needs one that is current.

Do the same for every entry before you run older code, which refuses `home:`. The full procedure is in [ADR 0069](adr/0069-project-homes-pin-declarations.md#rollout-and-undo).

## 7. Options, refusals and running it again

| Option | Does |
|---|---|
| `--id <id>` | Sets the factory's id: a lower-case letter, then at most seven lower-case letters or digits. By default it comes from the repository's name. An id that another registered factory uses is refused. |
| `--account <name>` | Picks the account when more than one may run in the repository. A sole eligible account is the default. |
| `--side <work\|personal>` | Declares the side of an installation that has none. It must match a side that is already declared. |
| `--home <path>` | Puts the project home there. It must be outside every Git repository, the checkout and Churn's state. |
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

On a work installation, these refuse too. Onboarding says them before it writes anything, and a worker, a `pi` run or the intake of work says them later. `<path>` is your `config.yaml`, and `<key>` is `accounts.<name>`.

| Refusal | Remedy |
|---|---|
| `account "<name>" has no model gateway: set <key>.env.ANTHROPIC_BASE_URL to its http(s) address in <path>` | Set the address. |
| `account "<name>" takes the gateway address from a secret: remove <key>.secretEnv.ANTHROPIC_BASE_URL in <path>` | Put the address in `env`. |
| `account "<name>" holds a plain credential: move <key>.env.<variable> to <key>.secretEnv in <path>` | Declare it under `secrets:`, and name it in `secretEnv`. |
| `account "<name>" bypasses the model gateway: remove <key>.<env or secretEnv>.<variable> in <path>` | Remove `CLAUDE_CODE_OAUTH_TOKEN` or the `CLAUDE_CODE_USE_` variable. |
| `account "<name>" has no gateway token: map <key>.secretEnv.ANTHROPIC_AUTH_TOKEN to a secret in <path>` | Add the line. |
| `account "<name>" names a gateway token that is not declared: add secrets.<secret> in <path>` | Declare the secret. |
| `account "<name>" got no gateway token from secret "<secret>": check secrets.<secret> in <path>` | Run the secret's command yourself, or set its variable. |
| `role secret "<secret>" would override the model gateway of account "<name>": remove it from the role` | Remove it from the role's secrets. |
| `account "<name>" names no pi models: set <key>.piModels.default to an anthropic/<model> in <path>` | Set it. Only onboarding without a registered home, and the warnings, ask for it. |
| `account "<name>" has no pi configuration: set piSignInDir for it in config.yaml to a directory that holds models.json` | Set it, and write `models.json` there. |
| `account "<name>": <file> cannot be read` or `… is not valid JSON` | Repair the file. It must be plain JSON. |
| `account "<name>": <file> has no providers.anthropic object` | Add it, as in section 1. |
| `account "<name>": <file> must set providers.anthropic.baseUrl to the address in <key>.env.ANTHROPIC_BASE_URL` | Make the two the same. |
| `account "<name>": <file> overrides the gateway's route or credential: remove <setting>` | Remove that setting. |
| `account "<name>": <file> may name only the provider anthropic: remove providers.<provider>` | Remove that provider. If you use it yourself, give Churn a `piSignInDir` of its own. |
| `account "<name>": <file> must set both providers.anthropic.apiKey to $ANTHROPIC_AUTH_TOKEN and providers.anthropic.authHeader to true, or neither` | Remove both, or set both. |
| `role "<role>" runs model "<model>", which does not go through the gateway of account "<name>": …` | Name an `anthropic/<model>` where the message says, in `piModels` or the role's `worker.md`. |

With a side, other commands on a repository refuse in one line. `churn roster`, `churn reconcile`, `churn timing` and the dashboard name each refused repository that is registered or has unfinished work, and the remedy.

| Refusal | Remedy |
|---|---|
| `<repo> is not registered on this <side> installation` | Add the `- path:` line under `factories:` that it prints, or run `churn onboard` for a repository with no factory. |
| `account "<name>" is not in the user config` | Add it under `accounts:`. |
| `account "<name>" may not run in <dir>, which is outside every tree …` | Add a `trees:` entry for the parent folder. |
| `account "<name>" may not run in <dir>; <tree> allows: …` | Name an allowed account in `factory.yaml`, or add this one to that `trees:` entry. |
| `<repo> names no account that can be read` | Set `x-churn.account` in the factory's `factory.yaml`, and approve it. |
| `<config.yaml> does not load` | Run `churn factories --json`, which shows why. Nothing is admitted until it loads. |

The `pi` sign-in messages above also refuse the intake of work. If a message ends in `is not the link to the account's sign-in: move it away`, move that file aside; Churn never removes it, because it may be a credential.

A home that cannot be used is refused on every installation. The checkout's `.factory/` is never read in its place.

| Refusal | Remedy |
|---|---|
| `<repo> has a .factory/, and no project home` | Run `churn home migrate` (section 4). |
| `The registered checkout <repo> is gone` | Relink it (section 5). |
| `The project home <path> is not the top of a Git checkout` | Restore it, or relink it (section 5). |
| `The project home <path> has no commit <sha>` | Fetch the commit into the home. |
| `This work started before <repo> had a project home` | Remove `home:`, finish or cancel that work, then add it again. |
| `This work is pinned to the commit <sha> of a project home, …` | Add the home back to the repository's entry. |

A config with one of these does not load. `churn factories --json` shows the message, which starts with the path of `config.yaml`.

| Refusal | Remedy |
|---|---|
| `/accounts/<name>/dropEnv "<entry>" would drop a variable that a session needs` | Remove the entry, or narrow the prefix. |
| `/driver/env <variable> is not the owner's to set` | Remove the variable. |
| `/driver/settings/<key> is not the owner's to set` | Remove the key. |
| `/accounts/<name>/mcpServers/…` | Correct the field at that path: one transport, a `tools` list, and plain names. |
| `/factories/<n>/driver/… (project "<path>") …` | Correct that field of that project's declaration: a server like an account's, not named `churn`, or a skill folder with a readable `SKILL.md` and a folder name of its own. |
| `not valid YAML at line <l>, column <c> (<code>)` or `not valid YAML: an alias cannot be resolved` | Correct the file there, or the alias. The message does not quote the text. |

`churn driver` refuses these before it starts Claude Code. It also gives the refusals above of a repository, a home and a work account's gateway.

| Refusal | Remedy |
|---|---|
| `<dir> is in no Git repository` | Give a folder of the project. |
| `<repo> is not registered` (without a side) | Add the `- path:` line that it prints, or run `churn onboard`. |
| `<repo> names no x-churn.id and x-churn.account that can be read in .factory/factory.yaml` | Set both, and approve them if the factory has a home. |
| `` `churn driver` does not take <flag> `` | Leave the flag out. It would change the model, prompt, settings, folder or sign-in, or start no interactive session. |
| `` `churn driver` runs no claude subcommand "<word>": … `` | Write a value as `--flag=value`, and put a prompt after a second `--`. |
| `` `churn driver <word>` is not a command yet; … `` | `start`, `stop` and `status` are reserved. For a folder of that name, write `./<word>`. |
| `Two entries of factories: name the checkout <repo>. …` | One of them declares `driver`. Keep one entry for the checkout. |
| `the driver skill "<name>" cannot be copied` or `the driver skills cannot be copied` | Remove dangling links, links to a parent folder and special files from the skill, and check that Churn's state folder can be written. |

When onboarding refuses, follow the remedy that it prints. If Claude Code does not trust the repository, run the exact command that it prints, which may set the account's config folder. Accept the trust question, exit, then run the onboarding command that it printed.

A second run does only the steps that are still missing. Use the same flags.

- **A missing or empty home** is created.
- **A home that holds the starter, file for file,** is kept.
- **An unregistered home that differs in any way** is refused. Move it away, or give another with `--home`. If a retry is refused because the starter has changed since the home was made, move the old unregistered starter home aside or choose a new home with `--home`.
- **A registered home** is yours, and is not compared with the starter.

Do not cancel the first order. Its slug is fixed, and onboarding does not submit that order a second time.

## 8. Steer the work

Watch the floor on the dashboard, which you start with `churn dashboard` and stop with Ctrl-C. It only shows: you act through the driver session or the commands that it prints. A blocked order says what it needs. The dashboard lists it under **Needs you**, with the reason and the command, and `ownerAction` in `churn roster --json` names the step. **Terminals** on the Floor page lists the terminals now running on this machine and on each remote machine that hc knows.

The **Terminals** list only shows. A worker there links to its order's row on **The line** when that row is present. If hc does not answer within half a second, the page says so and the rest of the floor still shows.

| `ownerAction.kind` | What to do |
|---|---|
| `merge` | The change touches the protected paths listed with it, or the list is empty and the reason says why. Read the diff, then run `churn merge <order id>` or press **Merge**. To send it back instead, write what to change in a file and run `churn say <order id> --text-file <file>`, which never approves or lands anything. |
| `reply` | Write what to do in a file and run `churn say <order id> --text-file <file>`, or press **Reply**. |
| `fix` | Something outside the order stopped it, such as a sign-in or an untrusted folder. Fix it, then follow the instruction shown. |
| `release` | You hold the order. Run `churn release <order id>`. |

Other commands:

| Command | Does |
|---|---|
| `churn hold <order id> [--until <order id>]` | Makes an order wait and stops its running worker, at no cost to its attempts. |
| `churn release <order id>` | Lets a held order go on. |
| `churn cancel <order id> [--yes]` | Ends an order for good. For a feature, it only lists the orders that it would cancel, until you add `--yes`. That ends all of them; a slice that already landed stays. |
| `churn curate discard <request id>` | Ends a request that you have not handed in, and stops its curator. |
| `churn wake <order id>` | Asks the foreman to look at an order again. |
| `hc read <terminal>` | Shows a worker's terminal. The roster names the terminal of each running attempt. |
| `churn worker-harness [claude-code\|codex]` | Shows, or switches, the harness of this project's future workers ([section 9](#9-the-subscriptions-allowance)). |
| `churn guide [topic]` | Shows a short page on how Churn works. Without a topic, lists the pages. |
| `churn --skill` | Prints the driver skill of the selected release, and in a registered project also its facts. It grants and starts nothing. |

**A refused order cannot be held or cancelled.** When a side no longer admits a repository, `hold`, `release`, `cancel`, `retire-task`, `wake`, `merge` and `say` all refuse its orders, and nothing new starts for it. Its queued work and waiting merges stay. To act on an order, first make the repository admitted again, as the refusal says, then run the command; `churn reconcile` takes up the waiting work. To stop a worker that is still running without doing that, run `hc kill <terminal>` with the terminal that the roster names.

A review sends findings back at most twice. The third request for changes since your last word blocks the order for you.

`churn driver "$REPO"` starts a Claude Code session that also hands in your requests, watches the floor and brings you its questions: see [Drive a factory from Claude Code](../README.md#drive-a-factory-from-claude-code).

### Production report

`churn report [--repo <path>] [--days <n>] [--previous] [--json]` only reads. It reports one project, as a whole and for each lane, over the last `n` × 24 hours (default 7), and shows `not recorded` (JSON null) where the records cannot prove a value. A group is a feature or a standalone order; it counts in the lane of its final landing order, else of its first order.

- **Landed:** groups with no open or blocked order whose final landing is in the window by its recorded time, or else its [restored](#landing-times) one, not counting slices or home patches apart; a merge with neither time, last updated since the window began, makes this and the changed lines, lead time and time shares not recorded.
- **Cancelled:** groups with no open or blocked order, no final landing and a cancelled order, timed by that order's last update; not recorded if a stopped attempt leaves it uncertain whether the cancellation was in the window.
- **Open now:** groups with an open or blocked order, whatever their age.
- **Changed lines:** lines added plus deleted by the landed groups, each measured from the default branch just before its landing to the commit that landed; not recorded if any landed group has no stored count, observed or [restored](#landing-times).
- **Lead time:** from Hand in, or from creation for an order with no request, to final landing, as the median (the midpoint of an even count) and the nearest-rank p90; not recorded if a Hand in is unknown.
- **Time shares:** for each landed group, the union of a measure's intervals clipped to its lead time, summed and divided by the total lead time, so measures may overlap; none is recorded if a Hand in is unknown or the total is 0.
- **Workers by role:** time with at least one attempt of the role running; not recorded if an attempt has no recorded end.
- **Merge gate:** time in recorded merge checks only, not the rest of the merge or an owner gate; not recorded if a landed group has none.
- **Waiting for the owner:** from a block to the owner's input, and from an owner gate's opening to its answer; not recorded for work from before the outbox, an unanswered gate, or a block that ended in another way than an input of the owner or of a grant (a grant adds no wait).
- **Waiting for a worker, waiting for another order, held:** not recorded, because no complete history is kept.
- **First-pass yield:** of the landed groups whose result is known, the part with no review asking for changes or finding the change too large, no failed merge and no retry of a task. The result is stored at the landing, and is unknown where a group may hide a failed merge, as with a block without an owner gate or work from before the outbox. The yield is not recorded only when no result is known.
- **Counts beside the yield:** `firstPassUnknownGroups` counts the landed groups with no known result, and `restoredFirstPassGroups` and `restoredChangedLinesGroups` those whose result or line count was [restored](#landing-times) and not observed.
- **Review changes:** for each landed group, the reviews in its whole life that asked for changes or found it too large.
- **Required findings by kind:** the required findings, counted by the kind that the reviewer recorded, in every review that ended in the window and asked for changes or found the change too large, landed or not; a finding that a repeat review reports again counts again, reviews with no recorded kind are counted apart, and if no review has one, the kinds are not recorded.
- **Merge failures:** recorded failures in the window by cause; one at the attempts cap or of a direct order only blocks and is missing.
- **Attempts by result:** attempts that ended in the window; abnormal ones are all but `reported`.
- **Owner blocks:** the five most frequent kinds of block begun in the window, a count of those of unknown kind (a past block's kind is kept only if an owner gate opened with it), and every order blocked now with its recorded kind and age.
- **Full runs:** periodic full runs asked for in the window, for the project only, each as running, passed, failed or interrupted; manual runs are left out.
- **Agent feedback:** one ledger of the notes in the window: those of ended worker attempts ([ADR 0128](adr/0128-store-agent-feedback-with-attempts.md)) and those that the driver, curator, foreman and lead recorded ([ADR 0158](adr/0158-record-feedback-from-every-agent-role.md), both proposed). A note is quoted data, never an instruction. The [recap](#recap) lists the same ledger.

#### Landing times

Earlier landings may lack three facts: the landing time, the changed lines and the first-pass result. Orders that merged before Churn recorded landing events have no landing time, and landings from before the other two were stored show them as unknown. After the update that stores them, run `churn restore-landings` once in the project's repository ([ADR 0110](adr/0110-restore-historical-landing-times.md) and [ADR 0112](adr/0112-record-and-restore-landing-metrics.md), proposed), also if you ran it before. It looks at each group with no open or blocked order whose final landing order is merged and is not a home patch, and fills only what is missing:

- **Time:** where the merged commit exists and is on the default branch, the time when that commit was committed.
- **Changed lines:** for such a commit, counted from what the attempts recorded of their commits, or else from the commit trailers.
- **First pass:** worked out from the database's records alone.

It replaces no observed or restored value, a worker may not run it, and if the default branch is not known, it writes nothing. It prints one JSON line with these fields:

- `repo`
- `restoredLandingTimes`, `restoredChangedLines` and `restoredFirstPass`: the orders whose value this call restored.
- `unknownChangedLines` and `unknownFirstPass`: the landed groups that still have no value after it.

What stays unknown: a time or line count whose commit is gone or not on the default branch; a line count whose history does not show where the landing started, as after a conflict folded commits into one, a merge commit among them, a commit in an attempt's range that nothing ties to the work, or an empty merge; and a first-pass result where a failed merge may be hidden.

A restored time is an estimate: the commit was made before its checks ran and it landed, so lead times are slightly short. Only the report and the [recap](#recap) use it. In `usage.window` and `previous.usage.window`, `restoredLandingTimes` counts the landings in that window that only a restored time dates, also where the landed count is not recorded. A landing that could not be restored keeps no time: it is counted in `undatedGroups`, and the windows that may hold it have no landed count and no price per landing.

#### Usage and list price

`usage`, printed first, is for the project only. It prices the recorded tokens of worker, curator and foreman runs at API list prices. It is **not a bill**: it says nothing about what you paid. A worker's attempt counts every request in its session record, helpers and subagents included. Lead runs are not counted, and neither is a run whose own Churn process was killed; the count of a killed curator or foreman run may be too low.

Where a Codex attempt is in the window, `usage.window` also has `byHarness`, over worker attempts only: each harness's usage and list price, minutes, and its `coldRuns`, `resumedRuns` and `unclassifiedRuns`. `churn timing` then splits that feature or order by harness too. An attempt with no recorded harness is under `unclassified`.

Where the session record cannot be trusted, an attempt's tokens are those of its transcript alone, which leave requests out. `lowerBoundRuns` counts these attempts: their tokens and price are in the figures, but are at least what was used, and they do not make a figure `partial`. A run in `missingTokenRuns` has no tokens at all. Of an attempt from before Churn recorded this, whether its tokens are a lower bound is unknown, and it is counted in neither way.

An attempt that used several models is priced part by part, and has no price if one part has none. A price card must therefore also list the helper models that Claude Code uses. Under `byModel`, the attempt counts once in each of its models, so those run counts may add up to more than `runs`.

It has two cohorts, which differ on purpose, so their totals do not add up to each other:

- **`window`:** every run that ended in the window, whatever became of its order. It is what the window used.
- **`settledOrders`:** every group that landed or was cancelled in the window, with all the runs of its lifetime, those before the window too. It is what finished work cost. A group whose landing or cancellation cannot be dated is counted in `undatedGroups` and left out.

The denominators:

- **Per landing:** the window's dollars divided by `output.landed`; not recorded if that is 0 or unknown.
- **Per run (`byRole`):** each average is over the runs of the role that have the value.
- **Median and p90:** over the landed groups that have the value, dollars and each token kind on its own. A group with no priced run is left out of the dollar figures and of `mostExpensive`; `missingTokenRuns` counts the runs that the token figures leave out.
- **Per changed line:** the sum of the value divided by the sum of the lines, over the landed groups that have both and a stored count above 0. A landed group with no count, neither observed nor [restored](#landing-times), has no line figure; `missingLineGroups` counts such groups.

Each row of `settledOrders.orders` and `mostExpensive` has the `id` of its group, its `title` and an `orderId`. `id` names the group, so for a feature it is a request ID; `orderId` is always a work order, the one that lands the group or else its first, and `churn timing <orderId>` shows the same group.

`--previous` adds `previous`: the window of the same length just before this one. Both windows are half-open, so what happened at the moment that divides them counts only in the current one. `previous` holds its `from`, `to` and `usage.window`, with its own landed count and price per landing; it has no `overall`, lanes or settled orders. Without the flag there is no `previous`.

A figure marked `partial` leaves out runs without a price (`unpricedRuns`): no recorded tokens, no recorded model, a model that the price card lacks (`missingPriceModels`), or no rate for a kind that the run used. Where a run does not say how long its cache creation lives, a Claude Code run is priced at the 1-hour rate ([ADR 0105](adr/0105-disclose-usage-pricing-assumptions.md), proposed), and `oneHourRateRuns` counts it; any other run is priced at the 5-minute rate, and `fiveMinuteRateRuns` counts it. Both are assumptions, not measurements. A run whose harness was not recorded counts as any other, so run `churn restore-usage` to fill it in. `recordedModelRuns`, `restoredModelRuns` and `inferredModelRuns` split the priced runs by how their model is known: recorded when the run ended, or restored from its transcript or inferred from a declaration by `churn restore-usage`. `rework` is the runs of an order that started after its first review that asked for changes, or its first failed merge; it may overlap `failedAttempts`.

Attempts that ran before Churn recorded their model have no price. After the update that brings `churn restore-usage`, run it once in the project's repository ([ADR 0104](adr/0104-restore-historical-usage.md), proposed). It reads each such attempt's own part of its session transcript and fills in the model. It fills the number of model calls and the cache lifetimes too where the transcript's token counts equal the recorded ones. It never changes a token total, and a repeat changes nothing that is already filled in. A worker may not run it. It prints one JSON line:

- `restoredModelRuns`: attempts whose model this call read from a transcript.
- `inferredModelRuns`: attempts whose model this call took from a declaration.
- `harnessRuns`: attempts whose harness this call filled in.
- `unresolvedModelRuns`: earlier attempts that still have no model.

A model is **inferred** when an attempt has no transcript any more: it is what the attempt's role declared in the exact definition that the launch record names by its hash, found in the project home or in the repository's history. An alias such as `opus` is taken to mean today's model ID. It was not measured, so no call count or cache lifetime is filled in.

An attempt stays unresolved when its transcript exists but cannot be read, shows several models or does not tell which part is the attempt's. Without a transcript, it stays unresolved when it has no launch record, no commit has a definition with that hash, or the role's declared model is not one Churn knows. The first run may take a while, because it searches the history for those definitions.

The bundled price card covers `claude-opus-5-6`, `claude-sonnet-5-6`, `claude-fable-5-2`, `claude-haiku-5-5`, `gpt-6.2-sol` and `gpt-6-luna`; [its README](../packages/cli/assets/pricing/README.md) gives its source and date. To price other models, or other rates, name a file in LiteLLM's format in your user `config.yaml`. It replaces the bundled card, and nothing is downloaded. `churn timing` uses the same card.

```yaml
reporting:
  priceCardPath: ~/prices/model_prices_and_context_window.json
```

#### Prompt cache lifetime

A factory may ask Claude Code for a prompt cache lifetime, `5m` or `1h`, for all its roles in `factory.yaml` ([ADR 0108](adr/0108-set-worker-cache-lifetime-at-launch.md), proposed):

```yaml
workerDefaults:
  x-churn:
    promptCacheTtl: 5m
```

A role's own value, in its `worker.md`, wins over the default:

```yaml
x-churn:
  promptCacheTtl: 1h
```

It needs Claude Code v2.1.242 or later. A role with a lifetime writes it to both `promptCacheTtl`, for the main conversation, and `subagentPromptCacheTtl`, for subagents, workflows and helper requests. A role without one writes neither. A role on another harness does not inherit the default. It is a request: only the recorded usage shows what was billed.

A new starter factory from `churn onboard` sets medium effort and a `5m` lifetime for its Claude Code roles, except `high` effort for the planner and `1h` for the tester-fixer. An existing factory is unchanged unless its owner copies these settings into it.

A Claude Code worker's launch also sets its environment, because Claude Code ranks these variables above the settings. It removes `FORCE_PROMPT_CACHING_5M`, `CLAUDE_CODE_PROMPT_CACHE_TTL`, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` and `ENABLE_PROMPT_CACHING_1H`, also where an account's `env` or a secret sets them, and then sets:

| Lifetime | Settings | Variables |
|---|---|---|
| `5m` | both `"5m"` | `FORCE_PROMPT_CACHING_5M=1` |
| `1h` | both `"1h"` | `CLAUDE_CODE_PROMPT_CACHE_TTL` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL`, both `1h` |
| unset | neither | none |

Managed settings may still interfere. Your driver session and checks are not affected.

- **Which to choose:** a five-minute cache write costs less, but a run that pauses for longer has to write its expired context again. Give `1h` to a role that often waits longer than that, such as one that waits on `churn check`.
- **Leaving it out:** Claude Code then chooses. On a subscription within plan usage, that is one hour for the main conversation.
- **Turning it on:** if you have a runtime release, run `churn update` first, because an older runtime refuses the key.
- **Comparing:** after the update, read `usage.window.byRole.<role>.tokens` and the role's list price in a `churn report` window that starts after the change.
- **Checking one order:** run `churn timing <order>` on a new order. An attempt of a `5m` role should show a positive count for 5 minutes (`cacheCreation5m` with `--json`) and 0 for 1 hour (`cacheCreation1h`), and one of a `1h` role the reverse.
- **Reading the counts:** `not recorded` is not zero. If the two counts add up to less than the cache creation (`cacheCreation`), the rest has no recorded lifetime. A price at the 5-minute rate proves nothing.
- **Wrong-lifetime writes:** `churn report` gives, for each role of the window, `wrongLifetimeRuns` and `wrongLifetimeTokens`, and `churn timing` a `cache writes` line under each role. The first counts the attempts that wrote any cache tokens at the lifetime that their launch did not ask for, and the second sums those tokens.
- **What is not counted:** an attempt is unknown where its launch recorded no lifetime (also every attempt from before the record), where its cache writes have no split, or where part of them is unsplit and none of the rest is at the wrong lifetime.
- **Reading a zero:** it does not prove that every request complied. Unknown attempts are not counted, and attempts with lower-bound tokens leave requests out.
- **Watching an update:** after `churn update`, read `churn report --days 1` for the settled attempts launched since. This is your own observation, not a merge check or a stop rule, and it guarantees nothing about helper requests whose lifetime the server controls.

Churn's own factory sets the `5m` default, and `1h` for the tester-fixer and the integration worker, which wait on checks. Before the owner merges a change that sets the key, the selected release must support it: run `churn update` first if it does not.

#### What a Claude Code worker launch leaves out

Nobody sits at a worker's terminal, so every Claude Code worker launch turns off prompt suggestions, the away summary and the feedback survey. It also leaves out six tools that no worker called in 293 sessions, and the built-in `claude-artifacts` MCP server, because tool definitions fill the context.

| Control in the launch | Effect | Docs |
|---|---|---|
| `"promptSuggestionEnabled": false` | hides prompt suggestions | [settings-reference](https://code.claude.com/docs/en/settings-reference) |
| `"awaySummaryEnabled": false` | writes no session recap | [settings-reference](https://code.claude.com/docs/en/settings-reference) |
| `"feedbackSurveyRate": 0` | a number, the chance of the survey: `0` keeps it away | [settings-reference](https://code.claude.com/docs/en/settings-reference) |
| `promptCacheTtl` and `subagentPromptCacheTtl`, `"5m"` or `"1h"`, and the matching cache variables | the role's [prompt cache lifetime](#prompt-cache-lifetime) | [settings-reference](https://code.claude.com/docs/en/settings-reference), [env-vars](https://code.claude.com/docs/en/env-vars) |
| `"enableArtifact": false` | turns the Artifact tool off, and keeps the `claude-artifacts` server out | [settings-reference](https://code.claude.com/docs/en/settings-reference), [artifacts](https://code.claude.com/docs/en/artifacts#disable-artifacts) |
| `--disallowedTools Artifact Workflow ScheduleWakeup AskUserQuestion ReportFindings ListAgents` | a bare name removes the definition from the model's context, not only refuses its calls | [cli-reference](https://code.claude.com/docs/en/cli-reference), [permissions](https://code.claude.com/docs/en/permissions) |

- **The artifacts server:** `--strict-mcp-config` alone does not keep it out ([cli-reference](https://code.claude.com/docs/en/cli-reference)). Turning artifacts off does ([artifacts](https://code.claude.com/docs/en/artifacts#disable-artifacts)).
- **Versions:** the two cache settings and `enableArtifact` need Claude Code v2.1.242 or later. We found no documented minimum for the other controls.
- **Environment:** the launch adds environment variables only for the [prompt cache lifetime](#prompt-cache-lifetime). `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION`, where set, takes precedence over `promptSuggestionEnabled` ([env-vars](https://code.claude.com/docs/en/env-vars)). A launch drops an inherited one, but an account's `env` or managed settings can still turn suggestions back on.
- **Not a role permission:** this is launch behavior under ADRs [0019](adr/0019-roles-render-to-isolated-launches.md) and [0074](adr/0074-account-mcp-servers-for-claude-code-workers.md). A role cannot opt out, even with an `allow` rule. Its permission rules, the role's and the account's MCP servers, and all other tools stay.
- **What the docs do not say:** whether `--disallowedTools` reaches subagents, or what it does on a resumed session that has already seen a tool. Churn passes it on every launch.

After `churn update`, you can check this on one **new** order with a Sonnet implementer whose lifetime is `5m`. This is your own observation, not a merge check or a factory proof.

1. Run `churn timing <order> --json`. For the implementer's step, expect `cacheCreation5m` above 0 and `cacheCreation1h` equal to 0. `not recorded` is not zero.
2. Take `transcriptPath` from the attempt's `attempt.json`, and list the tools that the model was sent:

   ```sh
   jq -r 'select(.type == "api-request-shape") | .shape.tools[]?.name' "<transcriptPath>" | sort -u
   ```

   Expect none of the six, and no tool of the `claude-artifacts` server. Empty output is not a pass: no request shape was recorded.
3. If the first fails, report both cache counts. If the second fails, report the full tool list.

### Recap

`churn recap [--repo <path>] [--since <timestamp> | --hours <n>] [--json]` only reads and stores nothing ([ADR 0154](adr/0154-show-a-read-only-project-recap.md), proposed). It shows one project for a window that ends now: the last 24 hours, or the last `n` hours with `--hours`, or from `--since`, a date and time with its timezone such as `2026-01-31T09:00:00Z`. The sections are:

- **Needs you:** what waits for you now, whatever the window.
- **Landed:** the groups that landed in the window, with their metrics.
- **Reviewer notes:** the optional findings of the reviews of those landings, each open in the review that gave it. A later review may have marked it fixed.
- **Done in your name:** what the driver did under your grant.
- **Carried by the driver:** the requests, answers and replies that came through the driver's shell ([ADR 0157](adr/0157-limit-and-attribute-marked-driver-shell-commands.md), proposed). Only the text has this section.
- **Stopped:** blocks, cancellations, failed requests and discards, with a reason only where the records tie one to that stop.
- **Agent feedback:** the notes recorded in the window by workers and by the driver, curator, foreman and lead ([ADR 0158](adr/0158-record-feedback-from-every-agent-role.md), proposed), as `churn report` lists them. The text and `--json` both show every note; `--json` also gives their count.
- **Spend:** the list price of the runs that ended in the window. Driver sessions are not counted.

The text shows at most 20 items in each section, and `--json` shows all. The exceptions are **Agent feedback**, whose notes the text shows in full, and **Carried by the driver**: the text shows all its items, and `--json` leaves them out. Where the records cannot show something, such as a database that cannot be read, the recap names the gap instead of showing nothing.

### Ask for a lane

A lane is a route of its own that a factory declares. This repository's factory declares five, the first five below. The starter declares two, `build` and `line-assembly`.

- `build` builds an ordinary fix or feature whose change is already known.
- `studio-layout` changes how Studio looks. You look at each changed screen before it lands.
- `architecture` assesses an area or a question, and fixes what fits.
- `integration` writes or repairs integration tests, or fixes what a failed full check shows.
- `rules-testing` writes the catalogue of the factory's rules, or tests catalogued rules with pure tests. You approve each order before it lands: answer `merge` or `revise`.
- `line-assembly` changes the factory's own `.factory/`, and never product code. See [Adopt `line-assembly`](#adopt-line-assembly).

**Add, change or remove a lane.** Ask for it like any other work: `churn curate new --repo "$REPO" --text-file <file>`, also in a factory that has no lanes yet. Name the lane that you want to add; the curator asks about a name, goal, route or approval point that it cannot tell. The draft has a preview as its outcomes: the operation, the goal, each stage with its role and checks, the new roles, the added checks and your approval points. For a removal it lists the open and blocked orders in the lane, which cannot land until the lane is back.

The draft always waits for your **Hand in** (`churn curate hand-in <request id>`, without `--lane`), and makes one order in no lane. How its change is approved depends on where the factory is:

- In the repository, only your `churn merge <order id>` lands it.
- In a project home, the order makes a patch, which you apply with `churn home approve "$REPO"`.

You can also write the lane yourself: follow [How to write a lane](../packages/cli/assets/write-lane.md). For a lane that shows you a screenshot of each changed screen before it lands, start from its [web UI example](../packages/cli/assets/write-lane.md#a-web-ui-change).

To ask for work in a lane, write rough words in a file and run `churn curate new --repo "$REPO" --text-file <file>`. Add `--external` for text that you did not write. The curator recommends a lane, with its reason. Nothing starts until you run `churn curate hand-in <request id>`. Add `--lane <id>` to choose another lane.

**The owner look.** A `studio-layout` order whose review approved is blocked with `reply`. No screenshot was taken or reviewed. Its reason, in `churn roster --json` and under **Needs you**, gives the question and the exact replies. Compare each changed screen with its mockup, as the plan's `screens` block pairs them, in your own Herdr app, or explicitly permit the driver to capture the screens there, for that session only. Write your reply in a file and run `churn say <order id> --text-file <file>`. The first line is `merge <code>` or `revise <code>`, copied from the reason. `revise` needs your directions on the lines below. Any other reply is refused, and `churn merge` does not skip the look. A revision needs a new review and a new reply, with a new code.

**The architecture report.** It lands as `docs/architecture/<order slug>.md`. It holds request text for each larger improvement. Nothing submits these requests: hand in each one yourself.

### Adopt `line-assembly`

`line-assembly` is the lane for changes to the factory itself ([ADR 0116](adr/0116-ship-line-assembly.md), proposed). A new project's starter has it. An existing factory adopts it with the requests below; nothing adds it by itself.

An order takes this lane's route only if the lane is named `line-assembly` and its `definition` check runs exactly `churn validate-definition`. Its planner, implementer and reviewer get a reference on factory definitions. One request makes one work order that changes only `.factory/`, and only your approval lands it.

**Before you start**

- **Update the runtime first,** with `churn update`. An older runtime runs `churn validate-definition` in a shell and fails the check.
- **A lane of the same name stays.** Churn never replaces a custom `line-assembly` lane, and its name alone does not give it this route. Ask for a change of that lane, or ask to rename it first and then add this one.
- **The factory needs a factory-wide check `typecheck`** and the roles `foreman`, `planner`, `implementer` and `reviewer`, as the starter has them.
- **Look up `x-churn.merge.policy` in `factory.yaml`.** With `manual`, which is also what a missing policy means, only an owner gate may lead to a merge, so the lane needs one to load. The request below asks for it in that case.

**1. In a factory without lanes, add the ordinary lane first.** Once a factory has any lane, ordinary work must name one. Write this to a file, run `churn curate new --repo "$REPO" --text-file <file>`, and approve the change as in step 3 before you go on:

```text
Add the lane `build`. Its goal: Do ordinary work on the project's code: a fix or a feature. It follows the same route as
the blueprint.
Copy the top-level blueprint exactly: the same stages, roles, inputs, outputs, prompts, checks, edges and gates. Change
nothing else in the factory.
```

**2. Ask for the lane.** Save this as a file, and run `churn curate new --repo "$REPO" --text-file <file>`. A lane definition draft has no field for prompt text or edges, so the request asks the curator to keep them in the draft's outcomes.

````text
Add the lane `line-assembly`. It needs no new role. It has an owner approval, at the stage `review`, only if `x-churn.merge.policy` is `manual` or not set. Change nothing else in the factory.

Put the YAML that applies and each of the three prompt files into the outcomes of the draft, word for word.

Goal: Change this project's own `.factory/` files, such as its lanes, stages, roles, prompts and checks, and never product code. One request makes one work order, never a feature.

Declare it under `x-churn.lanes` in `factory.yaml`. If `x-churn.layeredChecks.enabled` is true, also give the check `definition` the field `level: merge`.

```yaml
line-assembly:
  goal: >-
    Change this project's own `.factory/` files, such as its lanes, stages, roles, prompts and checks, and never
    product code. One request makes one work order, never a feature.
  checks:
    definition:
      run: churn validate-definition
      timeoutMinutes: 5
  blueprint:
    worker: foreman
    start:
      to: plan
    stages:
      plan:
        worker: planner
        inputs: The request.
        outputs: A numbered plan with the files to change and how to check each step.
        prompt:
          file: stages/line-assembly-plan.md
        to: implement

      implement:
        worker: implementer
        inputs: The plan, and any failed check or review findings.
        outputs: A short summary of what changed and why.
        prompt:
          file: stages/line-assembly-implement.md
        x-churn:
          checks: [typecheck, definition]
        to: review

      review:
        worker: reviewer
        inputs: The plan, the implementer's summary and the diff.
        outputs: Findings, each with a file and line.
        prompt:
          file: stages/line-assembly-review.md
        to:
          - stage: implement
            when: The review asked for changes, or a merge failed on a check or a conflict. Then review.
            x-churn:
              outcomes: [changes_requested]
          - stage: merge
            when: The reviewer approved the change.
            x-churn:
              outcomes: [approve]

      merge:
        worker: foreman
        prompt: Merge the approved branch into the default branch and remove its worktree.
        x-churn:
          action: merge
        to: end
```

If `x-churn.merge.policy` is `manual` or not set, the stage `review` has this in place of its `to`:

```yaml
gates:
  owner-approval:
    when: The review approved the change.
    prompt: Read the diff and the review. Land this change?
    outputs: "'merge' to land it, or 'revise' with what to change."
    x-churn: { openOn: [approve], answers: [merge, revise] }
to:
  - stage: implement
    when: >-
      The review asked for changes, the owner answered 'revise', or a merge failed on a check or a conflict. Then
      review.
    x-churn:
      outcomes: [changes_requested, revise]
  - stage: merge
    when: The owner answered 'merge'.
    x-churn:
      outcomes: [merge]
```

`.factory/stages/line-assembly-plan.md`:

```markdown
Plan the change to this project's own `.factory/` files that the request asks for, using the factory definition reference in your brief. Change no product code; if the request needs a change outside `.factory/`, report `needs_input`.

For each step name the files to change and, separately, the files only to read, and say how to check it: the definition must load, and every role and prompt file that it names must exist. Say which roles' access changes and why, and give each role the least access that its work needs. Drop or weaken no check. Say which running orders the change affects, following the reference on what an open order keeps and what a landing uses. End with what is out of scope.
```

`.factory/stages/line-assembly-implement.md`:

```markdown
Carry out the plan, using the factory definition reference in your brief. Edit only this project's `.factory/` files, where the reference or your brief says they are, and never product code. If this is a later attempt, fix the reported problem first and change nothing else. If the plan is wrong, report `failed` and say why.

Keep the definition loadable: every role and prompt file that it names exists, in the same change. Give each role the least access that its work needs. Drop or weaken no check.

If the result is a patch of the project home, run no check. Otherwise check with exactly `churn check`; run no test. The `definition` check runs at the merge, not in `churn check`. Say in your report which running orders the change affects.
```

`.factory/stages/line-assembly-review.md`:

```markdown
Review the whole change to the factory definition against the factory definition reference in your brief.

These are required: the change stays in `.factory/`; the definition loads; every role and prompt file that it names exists; each role has the least access that its work needs; no check is dropped or weakened; and the implementer's report says which running orders the change affects, rightly.

Follow your rules for a first or a repeat review. Report `changes_requested` only if a required finding remains. Otherwise report `approve`.

Record each finding as your brief's findings format says.
```
````

**3. Hand in and approve.** Read the draft that `churn curate list --json` shows. If it lacks a part of your request, or words it differently, say so with `churn curate answer <request id> --text-file <file>`. Then run `churn curate hand-in <request id>`, **without `--lane`**: a lane definition makes one order in no lane. Approve its result as the factory's place requires:

- **With a project home:** `churn home approve "$REPO"`.
- **In the repository:** `churn merge <order id>`.

**Ongoing edits.** Ask for one change of the factory in each request:

```sh
churn curate new --repo "$REPO" --text-file <file>
churn curate hand-in <request id> --lane line-assembly
```

Then approve with the same command of your placement: `churn home approve "$REPO"`, or `churn merge <order id>`. A draft that adds, changes or removes a lane is a lane definition: hand it in without `--lane`.

If the lane has the owner gate, an order in the repository stops at it first: answer with `churn say <order id> --text-file <file>`, as its reason says, and after `merge` run `churn merge <order id>`. With a project home the gate does not open, because `churn home approve` is your approval.

## 9. The subscription's allowance

**A work installation has no allowance.** Its workers use the gateway, so there is no usage probe, verdict or hold, and the two numbers below do nothing. A limit of the gateway is an ordinary failure, and it counts against the attempts. The rest of this section is about personal and unsided installations.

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

**Codex workers have their own meter**, which the two numbers do not change. It is read only from the session files of Codex workers that have ended, into `~/.local/state/churn/codex-meter.json`, and no login is read. From 95% used, no new Codex worker starts until the reset. Without a reading of the last five minutes that is complete and before its resets, one task of the factory runs at a time, so Codex workers mostly run one by one. The `pi` roles are not held. An attempt that ends on Codex's limit is charged as any failure ([ADR 0121](adr/0121-gate-codex-workers-on-recorded-allowance.md)).

**Switching a project to Codex is yours alone**, for the whole project, on a personal or unsided installation ([ADR 0122](adr/0122-switch-project-worker-harness.md)). Run `churn worker-harness codex` in the checkout, and `churn worker-harness claude-code` to switch back. Without an argument it prints the choice and each switchable role's harness, model and effort. A worker, a check, a driver session, the owner console and the runs that the factory starts cannot switch.

The roles that can switch are `planner`, `reviewer`, `implementer`, `integration` and `tester-fixer`. Each declares its alternate in its own `worker.md`:

```yaml
x-churn:
  alternateHarness:
    type: codex
    model: gpt-6.2-sol   # planner and reviewer; the others take gpt-6.1-terra
    effort: high         # optional: low, medium, high, xhigh, max or ultra
```

A switch to Codex is refused while a switchable role of the factory declares no alternate or has a permission rule that Codex cannot enforce, such as `WebFetch` (the bare names `Read`, `Grep` and `Glob` are accepted, but give Codex nothing), and while the Codex home cannot be used. A switch changes only later starts: running work is never moved.

`churn roster --json` shows the choice, the harness of each running and queued task, and a queued task's hold: for Codex with its window, reset and share used, which is `null` once the reading is stale. `harnessWait` on an order says why its factory cannot run the queued role on Codex. The dashboard lists the same harnesses, and that reason, under each row of the line, and shows an account's Codex meter on a card of its own, for an account that has a Codex worker, an alternate or a reading.

After a reset, held work starts at the next `churn` command, such as an open roster. No timer restarts it, and neither does the dashboard, which writes nothing. The foreman, curator and lead run on a `pi` sign-in, whose allowance the factory does not read. With a side, it is the sign-in in the account's `piSignInDir`. Without one, it is the sign-in in `~/.pi/agent`.

## 10. Where things are

| What | Where |
|---|---|
| The project home | `~/.config/churn/homes/<id>/`, unless you gave `--home`. Back it up: the factory is only there. |
| The project's records | `~/.local/state/churn/projects/<id>/churn.sqlite` |
| An order's logs | `~/.local/state/churn/projects/<id>/orders/<order>/`, with `wake.log` (the foreman), `merge.log`, `merge/<commit>/test.log`, and `merge/<commit>/<check>.files.<hash>.log` for a `runFiles` command |
| An order's worktree | `<repository>.churn-<order>`, beside the repository |
| An order's branch | `churn/<order>` |
| A feature's branch | `churn-feature/<name>-<8 characters>` |
| Your settings | `~/.config/churn/config.yaml` |

## 11. Limits and known gaps

These limits come with a project home:

- **Edit denies are tool permissions, not a sandbox.** A process running as you, such as a check or a command that a worker runs, can still write the home. Only an approved commit is read, but the same process could also reach `config.yaml`.
- **The code repository's Worktrunk hooks do not run** for a factory with a home. Only the hooks of your own `wt` config do.
- **There is no memory without a committed `.ai-memory.toml`** in the code repository. Churn's own repository has none, so its factory uses no memory; any other repository can still opt in.

These hold too. Each is on the [roadmap page](http://127.0.0.1:4173/projects/churn/roadmap/), which `churn dashboard` serves from [its data](roadmap/roadmap.json).

- **A check still runs as you**, outside the worker's permission rules, and can reach the files under `HOME` and the network. [Filtering its environment](#what-a-check-can-see) is not a sandbox. Protect the files that decide what a check runs, such as `package.json` and CI scripts.
- **A worker is not held to the files its order names** (`hold-to-files`). The review is what catches a stray edit.
- **`setupCommands` run only for Codex workers**, before the agent starts and outside its sandbox. Gates in `.factory/` are not acted on (`loader-warnings`). `churn onboard` shows the loader's warnings.
- **`merge.policy: manual` has not run on real work.** It also needs a gate on the review stage; the example in `packages/definition/test/fixtures/example/.factory/factory.yaml` shows one.
- **Nothing tells you of a blocked order while the roster is closed** (`blocked-notice`), unless a driver session is waiting.
- **Two factories with the same id collide** (`slug-collision`). Onboarding compares the id with each registered factory that it can read. It cannot compare one that it cannot read, and nothing checks an entry that you add to `config.yaml` yourself.
- **A signing key that asks for a passphrase or a touch can stall a merge or the start of an attempt** (`signing-key`). Onboarding only advises.
- **Churn's own Git runs no Git hook in order worktrees.** The `wt` creation hooks, and Git that a check starts itself, are separate. A git hook can still run at onboarding's commit of the home, where onboarding only advises.

## 12. Take the factory out again

1. Cancel what is open: `churn cancel <order id>` for each open or blocked order of the project, with `--yes` for a feature. Discard each request that you have not handed in: `churn curate discard <request id>`.
2. Remove the repository's entry, with its `home:`, from `factories:` in `~/.config/churn/config.yaml`. With a side, this refuses every remaining command for the repository's orders, so cancel them first.
3. Remove leftover worktrees and branches. `git -C "$REPO" worktree list` and `git -C "$REPO" branch --list 'churn/*' 'churn-feature/*'` show them.
4. To undo the landed changes, move the default branch back to `before-factory`, if you made that tag. That discards every commit made since, so look at `git -C "$REPO" log before-factory..` first.
5. The home and the project's records stay. Before you onboard again with the same id, move both `~/.config/churn/homes/<id>/` and `~/.local/state/churn/projects/<id>/` away, so that the old home and first order are not reused.

## 13. The owner console

`churn console [<repo>] [--continue]` opens an interactive Pi in the main checkout of a registered project ([ADR 0075](adr/0075-a-pi-owner-console-is-a-client.md)). Its assistant only reads, unless you let it work on requests (see [Autopilot](#autopilot)). It never writes files: a change goes to the factory, or you apply an exact patch yourself ([ADR 0077](adr/0077-the-owner-console-reviews-exact-patches.md)). `--continue` takes up the newest session of this console. It opens on the default model, also when the session was last on another one. [The verification procedure](owner-console-verification.md) says what has and has not been seen to work.

### Setup

Do this once. The console needs a registered project, a terminal, and `pi` on your `PATH`.

- **Personal installation:** the account's `piSignInDir` must hold a subscription sign-in (see [The `pi` sign-in](#the-pi-sign-in)).
- **Work installation:** the account needs its gateway, `piModels` and `models.json` (see [Work installations](#work-installations-the-model-gateway)). The console uses only that gateway.
- **Without a side:** the console opens, shows the floor and its history, and writes nothing. It calls no model. Declare a side to do more.

If model access is missing, the console still opens. It says `inference is off:` with the reason, and `/churn` works as far as the side allows.

### Models

The console has its own models ([ADR 0076](adr/0076-the-owner-console-chooses-its-models.md)). The models of the factory's roles do not choose them. You need no setting: a personal console opens on `openai-codex/gpt-6.3-astra` and also allows `openai-codex/gpt-6.2-sol`, and a work console opens on the foreman's model of `piModels` and allows the models in `piModels`.

`console.defaultModel` names the model that it opens on, and `console.allowedModels` those that it may use. The default must be one of the allowed ones. In `config.yaml` of a personal installation, where every name is an `openai-codex/<model>`:

```yaml
console:
  defaultModel: openai-codex/gpt-6.2-sol
  allowedModels: [openai-codex/gpt-6.2-sol, openai-codex/gpt-6.3-astra]
```

On a work installation, `console` only narrows the account's `piModels`. With `piModels: { default: anthropic/<model-a>, foreman: anthropic/<model-b> }`:

```yaml
console:
  defaultModel: anthropic/<model-a>
  allowedModels: [anthropic/<model-a>, anthropic/<model-b>]
```

In the console, `/model` opens a list of the allowed models to choose from, and Ctrl+P cycles through them. Tab in the list also shows Pi's other models. On one of those the console says so and sends nothing. It never changes the model for you, also not after a failed request. A model in the list may still be one that your account cannot use: that shows only when you send a message.

### The `/churn` controls

A widget shows the project, the side, the model or why there is none, the allowed models, the assistant's mode, whether a direct edit is proposed, the counts, and the new notices. `/churn` opens the menu:

| Entry | Does |
|---|---|
| `New request` | Submits a request. It is first: the factory is the normal way to change code. |
| `Review direct edit` | Shows the patch that the assistant proposed, and lets you apply it (see [Direct edits](#direct-edits)). Not without a side. |
| `Return to read-only` | Drops the proposal that waits. Shown only while one does. It does not change the assistant's mode. |
| `Autopilot` | The assistant's mode, your grants and the decisions they ask of you (see [Autopilot](#autopilot)). Not without a side. |
| `asked:`, `drafted:`, `failed:` | Shows the request whole. Then **Answer**, **Hand in** or **Revise**, or **Retry with an answer**. |
| `run ended:` | A request whose curator was killed. Run `churn curate list --json` in another terminal: it marks the request `failed:`, and then you can retry it here. |
| `held:`, `needs you:` | Shows why the order waits, and the command to run where there is one. A blocked order is under `needs you:`. |
| `home approval:` | Shows the `churn home approve` command. |
| `unknown write:` | A write whose outcome is not known (see Recovery). |
| `Acknowledge notices (N)` | Hides the notices of this terminal. The items stay in the menu until they are resolved. |
| `History` | Goes from request to order to outcome, with reasons and release conditions. |
| `Refresh`, `Close` | Reads the floor again, or leaves the menu. |

In a long view, the arrow keys and Page Up and Page Down scroll, Enter goes on to the actions and Escape goes back. Every write asks you to confirm the project, the origin, the request and its revision. Questions and drafts need the terminal interface.

### Owner text and external text

The difference decides what may happen without you.

| Where the text comes from | Origin |
|---|---|
| **Type it** | owner |
| **From a file**, after you confirm that you wrote it | owner |
| **From a file**, otherwise | external |
| **From the assistant's last message**, also after your edits | external |
| An answer or a revision | owner: write it yourself. No default is filled in or sent for you. |

In a factory without lanes, a work order drafted from an owner request with no assumptions is handed in by itself, and the factory starts on it. A factory with lanes, such as a new starter, waits for **Hand in**. An external draft always waits for **Hand in**.

### Direct edits

For a small change that you do not want to send through the factory, ask the assistant for it. In every mode the assistant can only propose it: a proposal changes nothing, and only one waits at a time.

1. Choose **Review direct edit**. It shows the assistant's summary, the files and the whole diff. Control and invisible characters show as `<U+XXXX>`, and tabs as `⇥`.
2. Enter goes on to the choices. Escape goes back, applies nothing and keeps the proposal.
3. To decline, choose **Cancel: change nothing**, which is first. It writes nothing and drops the proposal. To change your mind, ask the assistant for a new one.
4. To change the files, choose **Apply this patch**. It writes what the diff showed. If a file, the session, the config or the proposal changed since you were shown it, nothing is applied, and you ask for a new proposal.
5. **Use the factory instead** opens the summary and the diff as external text for a new request. Nothing is submitted until you confirm.

**An applied change is uncommitted in your main checkout.** It has no proof, no review and no landing: read it, test it and commit it yourself. An edit of a file that the console is bound to, such as `factory.yaml` of a checkout without a home, needs a restart of the console (see Recovery). A direct edit cannot delete or rename a file or change its mode.

### Autopilot

`/churn`, `Autopilot` shows your grants, then lets you choose the assistant's mode ([ADR 0078](adr/0078-delegated-factory-authority.md)).

| Mode | The assistant may |
|---|---|
| **Read-only** | Read. It is the default. |
| **Assisted** | Submit, answer, revise or hand in one request at a time. Each call first shows you the action, the request, its revision, its origin and the whole text. It runs only if you say yes. |
| **Autopilot** | Do the same without asking, as far as the one live grant that you pick allows. It cannot write its own text for a revision. |

The mode is kept in memory only. After a start, a reload, a change of session, or a change of anything that the console is bound to, it is Read-only again. What you type in the chat gives no permission.

**A grant** says what the factory may do without you. Choose **New grant**, and type the outcome, the criteria (one per line, with `visual:` before one that needs eyes) and the paths (a file or `dir/**`, with `!` before one to leave alone). Then pick the permissions, the choices it may make, the retries, the work at once, the hours, and an optional monetary ceiling. It shows the whole grant before you issue it. A live grant moves its work also with the console closed, in every mode. It moves only what was submitted under it, and never what you took over. Each answer and correction that it makes with the console closed counts as a retry.

To stop it, open the grant and choose **Pause** or **Revoke**. Both stop new operations, launches and landings by the foreman. Running work finishes, and the console names it. **Resume** takes up a paused grant and the work that the pause stopped, and new limits take up what the old ones stopped. A revoke is final. Neither undoes a landing.

**These always come back to you**, as a decision under `Autopilot` or as a blocked order:

- a question about breaking or changing behavior, or one with no kind;
- a draft that does not match the criteria word for word after correction, or that leaves the grant's paths;
- a protected path, a failed or missing approval, and anything else that only your `churn merge` or reply moves;
- a failure that looks like sign-in, access or quota, and work whose retries are used up.

A grant without a ceiling reads **No monetary ceiling**: nothing limits what it spends but the retries, the work at once, the expiry and the allowance. Churn has no enforceable price for any route today, so **a grant with a ceiling pauses at its first paid launch**.

**A deadline waits for the next Churn process.** Nothing sleeps until a grant expires or a piece of work stalls. It is seen when some `churn` command or factory run happens next.

### How current the floor is

- The widget reads the floor every 15 seconds. `/churn` reads it when the menu opens, and again before a write.
- A newly actionable item gives one notice. What you acknowledged is recorded for one Pi process and one session.
  - After `/reload`, unresolved items are announced again, except those that you acknowledged.
  - After you quit Pi and open it again, and after `/new`, `/resume` or `/fork` to another session, all unresolved items are announced again, also those that you acknowledged. Back in an earlier session of the same Pi process, its acknowledgements count again.
- `history may be missing` means that the event record was replaced or could not be read. What needs you is still read from the current records.
- **History is partial.** It lists every unfinished order, the newest 30 merged or cancelled ones and the newest 30 handed-in requests. It does not backfill: an older order may say that its request is not recorded. Long texts are cut and marked.
- The assistant gets one briefing at your first message in a session, and again after a resume. It is as old as its read time. It lists at most 60 documents of the default branch's last commit, so uncommitted files are not there.

### Work outside the console

The console shows these commands and does not run them. Run them in another terminal.

| To | Run |
|---|---|
| Merge an order | `churn merge <order id>` |
| Reply to a blocked order | `churn say <order id> --text-file <file>` |
| Release a held order | `churn release <order id>` |
| Approve a home patch | `churn home approve '<repo>'` |
| Recover a request whose curator was killed | `churn curate list --json` |

### Recovery

The console is bound at launch to `config.yaml`, the approved commit of the home, the `churn` executable, `factory.yaml` of a checkout without a home, and `models.json`. **After a change to any of them, quit and run `churn console` again.** A home approval and an update of Churn are such changes.

| Refusal | Remedy |
|---|---|
| `Churn changed since this console started` | Quit, and run `churn console` again. |
| `the console's extension changed`, or `not a session of this console, or Churn changed` | Restart the console. To go to a session of another checkout, open the console there. |
| `no side is declared` | Set `side:` in `config.yaml` (section 1), then reopen. |
| `console.<setting> names "<model>"` | On a personal installation name only `openai-codex/<model>`; on a work installation only models of the account's `piModels`. Reopen. |
| `the default model <model> is not in console.allowedModels` | Set `console.defaultModel` to a listed model, then reopen. |
| A `pi` sign-in or gateway message | Follow the remedy in section 7, then reopen. |
| `this Pi has no safe way to reach <model>` | Check the installed Pi version and the model's name. |
| `Pi has no model` | Sign in, or select an allowed model with `/model`. |
| `<model> is not one of this console's models` | Select one of the listed models with `/model`. |
| `<model> is allowed but not in this Pi's model catalog` | Update `pi`, pick another model with `/model`, or set `console.defaultModel`. |
| `<model> would go to another address` | Check `models.json`. |
| `the model request failed for sign-in or access` | Sign in again in the account's `piSignInDir`, or on a work installation check the gateway token. Or pick another allowed model with `/model`: your account may not have this one. |
| `the direct edit was not applied: …` | Read the reason and check the files that it names. Ask for a new proposal, or use the factory. |
| `request <id> has changed since it was read` or `changed since you opened it` | Nothing was sent. Open the request again and check it. |
| `another write is in flight` | Nothing was sent. Wait, then try again. |
| `the floor could not be read: …` | Follow the message. For an older database, run `churn reconcile`. It is not an empty floor. |
| `<dir> is not in the main checkout: run it in <repo>` | Run it there. |
| `` `churn console` needs a terminal on stdin and stdout `` | Run it in a terminal, without pipes. |
| `<file> is not a session of <repo>` | Move the file away, or leave out `--continue`. |
| `<file> could move the model route` or `is a sign-in beside the gateway` or `sets httpProxy` | Move the file away, or remove the setting. |

Refusals about the repository, its account and its home are those of section 7, and they stop the launch.

**An unknown outcome** means that a write was started and no result came back, for example because `churn` was stopped. It may or may not have applied. The console keeps the write's key, also across restarts, and lists it as `unknown write:`.

1. Look at the floor and `History` for what became of it.
2. To send it again, choose **Retry with the same key**. The same key cannot apply the write twice. After a restart, you must give exactly the same text again.
3. If the retry is refused, the outcome is still unknown: the refusal says nothing about the first attempt.
4. **Drop the record** only when you know what happened. The key is lost with it, and sending the text anew may do the work twice.

### Limits

- **No model turn of the console does not mean a free factory run.** Opening, refreshing and `/churn` call no model. The curator and the workers that your requests start do, and so does each chat message you send.
- **The assistant cannot run or write anything.** It has `read`, `grep`, `find`, `ls`, `churn_evidence` and `propose_edit`. So it cannot run a test to check what it says.
- **The console is not a sandbox.** The read tools can read outside the checkout, with your permissions, and what they read goes to the model. The text of requests, records and documents reaches it too. Marking that text as data is neither a sandbox nor an enforcement guarantee.
- **A direct edit is yours to check.** Another process on your machine can change a file while it is written.
