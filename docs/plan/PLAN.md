# Build plan for v0.1

> History. [ADR 0025](../adr/0025-no-daemon-tables-events-herdr-app.md) replaced this design. The current work is in [BACKLOG.md](BACKLOG.md).

The decisions behind this plan are in [`docs/adr/`](../adr/README.md), with the vocabulary used here. If this plan and an accepted ADR disagree, the ADR wins and the plan must be fixed.

## 1. Scope of v0.1

v0.1 is done when the owner can run this script on this repository and see what it says.

**Before the first command.** `.factory/` must be committed on `main` (WP-12). `sf` is not on `PATH`, and the default `node` is 20, so the shell needs Node 24 and an alias. The daemon serves the page from `packages/web/dist`, which must be built first.

```sh
cd ~/Desktop/SocialSystemsLab/software-factories
export PATH=/Users/bpallam2/.nvm/versions/node/v24.20.0/bin:$PATH
alias sf="node $PWD/packages/cli/src/main.ts"
npm ci
npm run build -w @sf/web
```

**Set up once**

```sh
sf daemon install          # writes the LaunchAgent and starts the daemon
sf register .              # adds this checkout to ~/.config/software-factories/config.yaml
                           # then name the account and its tree there, as in section 3
sf trust .                 # opens Claude Code here on the factory's account; accept the folder once
sf validate                # "sf: valid, 0 errors"
sf plan                    # "+ 4 roles, + 2 checks, + 4 stages ..."
sf apply                   # "sf: applied 3f9a1c2"
sf apply                   # "sf: no changes"
sf ui                      # opens the web app
```

**Give work, in the room**

1. Type `/work Add a --factory option to sf ls`. The item `sf-1` appears with status `running`, stage `plan`.
2. Open `sf-1`. The timeline shows the worktree, the setup command, and the planner's run. The direction panel shows the planner's latest steps. `sf attach sf-1` shows the live session while the planner runs. Its terminal is named `sf-1-r1-l1-plan`.
3. The plan appears in the thread. The implementer starts in `software-factories.sf-sf-1-add-a-factory-option-to-sf-ls`.
4. While the implementer works, type "Keep the output unchanged when no factory is named" in the thread. The implementer receives it.

**Kill the daemon while the implementer works**

5. Run `kill -9 $(sf daemon pid)`. The worker's terminal keeps running. launchd starts the daemon again, the page reconnects, and `sf-1` is still `running` with the same terminal and no second worker.

**Checks, review, approval, merge**

6. `typecheck` and `test` run in their own terminals. If one fails, the item returns to `implement` with the failing output, without the owner doing anything.
7. The reviewer reads the diff and reports `approve`. The item is `waiting`, and the room shows "sf-1 needs you" with the diff and the buttons `merge` and `revise`.
8. Press `merge`. The item becomes `done`. `git log main` shows one new commit with the trailer `Work-Item: sf-1`. The worktree, the branch, and the item's terminals are gone.

No model credential is configured for the daemon at any point. Every step can also be done from the CLI: `sf work`, `sf say`, `sf answer`, `sf attach`.

## 2. Repository layout

npm workspaces. Each package has `src/`, `test/`, and scripts `typecheck` and `test`.

| Path | Package | Responsibility |
|---|---|---|
| `packages/contracts` | `@sf/contracts` | Types shared between packages. The only runtime code is two error classes and the list `PROMPT_KEYS`. |
| `packages/definition` | `@sf/definition` | Read `.factory/` and user config, validate, normalize, hash, and compare. |
| `packages/hc` | `@sf/hc` | `HcDriver` over `hc connect`. |
| `packages/wt` | `@sf/wt` | `WtDriver` over the wt CLI. |
| `packages/agents` | `@sf/agents` | Agent adapters, `sf report`, `sf launch`. |
| `packages/engine` | `@sf/engine` | The work item task, documents, commands, and rooms. The only package that imports pi-durable. |
| `packages/journal` | `@sf/journal` | State directory paths, journals, briefs, applied definitions. |
| `packages/daemon` | `@sf/daemon` | `Effects`, the supervisor that watches hc, recovery, and the HTTP and WebSocket server. |
| `packages/web` | `@sf/web` | The web app. Imports only `@sf/contracts`. |
| `packages/cli` | `@sf/cli` | The `sf` command and the LaunchAgent. |
| `e2e` | none | Tests of the whole system with the stub agent. |
| `spikes` | none | Evidence for decisions. Nothing imports from here. |

Allowed imports: every package may import `contracts`. `daemon` may import `hc`, `wt`, `agents`, `engine`, `journal`, `definition`. `agents` may import `definition`. `cli` may import `daemon`, `agents`, `definition`, `journal`. Nothing else crosses.

State directory, mode 0700, `~/.local/state/software-factories/` (override: `SF_STATE_DIR`):

```text
daemon.lock.db                       held with an exclusive SQLite lock while the daemon runs
daemon.lock                          the daemon's pid, for messages only
daemon.log  token  sf.sqlite
bin/sf                               the executable that hc and workers call; written by the daemon
definitions/<hash>.json              applied definitions, never changed
items/<item>/                        see ADR 0012
bench/<suite>/<time>/                results
```

User config is `~/.config/software-factories/config.yaml` (override: `SF_CONFIG_DIR`). Tests must set both variables, and `HC_SESSION`, so that they never touch the owner's daemon or terminals.

## 3. Resource schemas

Spec fields are defined by the copied schemas in `packages/definition/schemas/`. This section lists what the local runtime reads and the `x-sf` keys it adds. An unknown key inside `x-sf` is an error.

| File | Spec fields used | `x-sf` keys |
|---|---|---|
| `factory.yaml` | `schemaVersion`, `name`, `description`, `codeForges`, `repositories` (one), `secrets`, `mcpServers`, `workerDefaults`, `scorerDefaults` (validated only), `blueprint` | `id` (required), `account` (required), `merge.policy` (`manual`), `merge.target` (`main`), `limits.workers` (3), `limits.attempts` (3), `protectedPaths` (`[]`), `checks.<name>.{run, timeoutMinutes (15), required (true)}` |
| `workerDefaults`, `workers/<name>/worker.md` | `description`, `workerRole`, `model` or `harness`, `runner`, `secrets`, `mcpServers`, body | `guidance` (`[]`), `permissions.{access (read), unlisted (deny), allow, deny}` |
| blueprint stage | `worker`, `prompt`, `inputs`, `outputs`, `gates` (at most one), `to` | `action` (`work` or `merge`), `checks`, `attempts` |
| blueprint gate | `when`, `prompt`, `outputs` | `openOn`, `answers` (both required) |
| blueprint edge | `stage`, `when` | `outcomes` (required in a list) |
| `runners/<name>.yaml` | `description`, `platform`, `setupCommands` | `machine` (`local`) |
| `skills/`, `workers/<name>/skills/` | `SKILL.md` folders | none |
| `benchmarks/<suite>/suite.yaml` | `name`, `stage`, `configurations`, `tasks` | none |
| `benchmarks/<suite>/tasks/<task>.yaml` | all | `checks` (hidden, same form as in `factory.yaml`) |
| `scorers/`, `automations/`, `webhooks/` | validated, then reported as inactive | none |

Defaults are in parentheses. ADR 0004 lists the features that are errors.

**Inheritance.** `x-sf` in `worker.md` overrides `workerDefaults` key by key; `guidance`, `permissions.allow`, and `permissions.deny` replace the inherited lists, as the spec's lists do. A sparse `harness` override inherits the missing fields.

**Secrets.** The agent gets each of the role's `secrets` as a variable of the same name, and its local MCP servers inherit them. A remote MCP server names one as `${NAME}` in `headers` or `url`. The value never appears in a file.

**Cross-file rules** `sf validate` must check, beyond the spec's own in SPEC.md §5:

1. Every check, worker, runner, prompt file, and guidance file that is named exists. A guidance path is relative to the repository root and stays inside it.
2. The outcomes a worker may report in a stage are its edges' `outcomes` plus its gate's `openOn`, without the gate's `answers`. Answers and worker outcomes must not share a word. Each worker outcome leads to the gate or to exactly one edge, not both. Each gate answer leads to exactly one edge. A plain `to: x` accepts `done`.
3. `needs_input` and `failed` are reserved and must not be declared.
4. With `merge.policy: manual`, every edge into a merge stage accepts only answers of that stage's own gate. A plain `to` into a merge stage is an error.
5. Every required check of the factory is run by at least one stage.
6. Only a merge stage may use the foreman as its worker. A merge stage has no checks, gate, or prompt behavior; its prompt is for readers.
7. `x-sf.id` matches `^[a-z][a-z0-9]{0,7}$` and is unique among registered factories.
8. `x-sf.account` exists in user config and may run in the checkout's directory (ADR 0022). This rule needs user config; `loadDefinition` does not check it, `checkAccount` does.

9. `merge.target` is the repository's default branch (ADR 0023). A definition with another target cannot be applied.
10. No check is named `setup-<n>`. The engine uses these names for setup commands.

Warnings: a root `CLAUDE.md` or `AGENTS.md` that no role lists as guidance; a guidance file with an `@` import, which is not followed; any hook in `.config/wt.toml` other than `pre-start` and `post-start`, because it will not run (ADR 0023).

**User config**

```yaml
port: 7411
maxWorkers: 3
factories:
  - path: ~/Desktop/SocialSystemsLab/software-factories
accounts:
  personal:
    env: {}                       # the login stored in ~/.claude
  work:
    env: {}                       # plain values the work login needs
    secretEnv:
      ANTHROPIC_AUTH_TOKEN: claude-work
trees:                            # the same rule as the owner's shell guard
  - path: ~/Desktop/Workspaces
    accounts: [work]
  - path: ~/Desktop/SocialSystemsLab
    accounts: [personal]
secrets:
  claude-work:
    command: [security, find-generic-password, -s, claude-work, -w]
# foremanModel: { provider: anthropic, modelId: claude-sonnet-5-6, secret: <secret name> }
```

The variables of `work` are an example. The owner fills in what the work login really uses.

### Example: this repository's `.factory/`

These files pass the spec's 0.2.0 schemas. The repository owner is assumed, since the checkout has no remote. The benchmark's commit is a placeholder that WP-14 replaces. No role lists `guidance`, because this repository has no `AGENTS.md` yet.

`.factory/factory.yaml`

````yaml
schemaVersion: "0.2.0"
name: software-factories
description: Builds the local software factory runtime with itself.

codeForges: [github]
repositories:
  - owner: SocialSystemsLabs
    name: software-factories

workerDefaults:
  harness:
    type: claude-code
    model: sonnet
  runner: mac

x-sf:
  id: sf
  account: personal
  merge:
    policy: manual
    target: main
  limits:
    workers: 3
    attempts: 3
  protectedPaths:
    - .factory/**
    - .config/wt.toml
    - package.json
    - "**/*.pem"
  checks:
    typecheck:
      run: npm run typecheck
      timeoutMinutes: 5
    test:
      run: npm test
      timeoutMinutes: 15

blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      outputs: A numbered plan with the files to change and how to check each step.
      prompt:
        file: stages/plan.md
      to: implement

    implement:
      worker: implementer
      inputs: The plan, and any failed check or review findings.
      outputs: A short summary of what changed and why.
      prompt:
        file: stages/implement.md
      x-sf:
        checks: [typecheck, test]
      to: review

    review:
      worker: reviewer
      inputs: The plan and the implementer's summary.
      outputs: Findings, each with a file and line.
      prompt:
        file: stages/review.md
      gates:
        merge_approval:
          when: The reviewer approved the change.
          prompt: Checks passed and the reviewer approved. Merge this into main?
          outputs: "'merge' to merge, or 'revise' with what to change."
          x-sf:
            openOn: [approve]
            answers: [merge, revise]
      to:
        - stage: implement
          when: The reviewer asked for changes, or the owner answered 'revise'.
          x-sf:
            outcomes: [changes_requested, revise]
        - stage: merge
          when: The owner answered 'merge'.
          x-sf:
            outcomes: [merge]

    merge:
      worker: foreman
      prompt: Merge the approved branch into main and remove its worktree.
      x-sf:
        action: merge
      to: end
````

`.factory/runners/mac.yaml`

````yaml
description: The owner's Mac.
platform:
  os: macos
  arch: aarch64
setupCommands:
  - npm ci
x-sf:
  machine: local
````

`.factory/workers/foreman/worker.md`

````markdown
---
description: Talks with the owner in the room and turns requests into work items.
workerRole: foreman
---
You are the foreman of this factory. Turn what the owner asks into work items with a clear title and a body that says what must be true when the work is done. Ask one question if the request is unclear. Report status in short, plain sentences. You cannot approve a gate; point the owner to it.
````

`.factory/workers/planner/worker.md`

````markdown
---
description: Reads the code and writes a plan. Changes nothing.
workerRole: spec
harness:
  model: opus
  reasoningLevel: high
x-sf:
  permissions:
    access: read
    unlisted: deny
    allow: [Read, Grep, Glob, "Bash(git log *)", "Bash(git diff *)", "Bash(ls *)"]
---
You plan changes to this repository. Read `docs/adr/README.md` and the ADRs the request touches first. Prefer the smallest change that fully solves the request. Name the files to change and the check for each step. If an ADR must change, say so.
````

`.factory/workers/implementer/worker.md`

````markdown
---
description: Makes one scoped change and runs the checks.
workerRole: implement
x-sf:
  permissions:
    access: write
    unlisted: deny
    allow: [Read, Grep, Glob, "Bash(npm test *)", "Bash(npm run *)", "Bash(npm ci)", "Bash(git diff *)", "Bash(git status *)", "Bash(git log *)", "Bash(ls *)", "Bash(mkdir *)"]
    deny: ["Bash(npm publish *)"]
---
You make one scoped change in the worktree you start in. Follow the plan and the style of the code around it. Add tests for new behavior. Run the checks before you report. Do not commit; the daemon does that.
````

`.factory/workers/reviewer/worker.md`

````markdown
---
description: Reviews the diff against the plan. Changes nothing.
workerRole: review
harness:
  model: opus
x-sf:
  permissions:
    access: read
    unlisted: deny
    allow: [Read, Grep, Glob, "Bash(git log *)", "Bash(git diff *)", "Bash(git show *)"]
---
You review a change as a strict maintainer. Look for wrong behavior, missing tests, weakened tests or checks, and code outside the plan's scope. Ignore style that the repository's tools already enforce. Do not trust the summary; read the diff.
````

`.factory/stages/plan.md`

````markdown
Write a plan for the work item. For each step give the files to change and the command that shows it works. End with what is out of scope.
````

`.factory/stages/implement.md`

````markdown
Carry out the plan. If this is a later attempt, fix the reported problem first and change nothing else. If the plan is wrong, report `failed` and say why.
````

`.factory/stages/review.md`

````markdown
Review the branch with `git diff main...HEAD`. Report `approve` if it can be merged as it is. Otherwise report `changes_requested` with each finding on its own line.
````

`.factory/skills/durable-tasks/SKILL.md`

````markdown
---
name: durable-tasks
description: Rules for changing the pi-durable task in packages/engine. Use before editing any phase, signal, or document.
---
1. End every phase with a commit of a new state.
2. A phase can run again from its first line. Look up before you create.
3. Wait by sleeping on a signal key, never inside a phase. Use a new key for each wait.
4. If a stored shape changes, raise `version`, add `migrate`, and test it with an old record.
````

`.factory/benchmarks/core/suite.yaml`

````yaml
name: Core changes
description: Small past changes to this repository.
stage: implement
configurations:
  - name: sonnet
    workers:
      - worker: implementer
        harness: { type: claude-code, model: sonnet }
  - name: opus
    workers:
      - worker: implementer
        harness: { type: claude-code, model: opus }
tasks: [wt-remove-missing-branch]
````

`.factory/benchmarks/core/tasks/wt-remove-missing-branch.yaml`

````yaml
title: Removing a missing branch is success
prompt: WtDriver.remove throws when the branch does not exist. Make it return removed false instead, and test it.
successCriteria: A missing branch gives removed false, other failures still throw, and a test covers both.
startingRepoRefs:
  - github.com:SocialSystemsLabs/software-factories@0000000000000000000000000000000000000000
x-sf:
  checks:
    hidden-remove:
      run: npm test -w packages/wt
````

## 4. Contracts

WP-00 copies these files as they are, plus an `index.ts` that exports each. They pass `tsc --strict` with `erasableSyntaxOnly`. A worker that needs a change must report it; only the orchestrator edits contracts after wave 0.

#### `packages/contracts/src/definition.ts`

```ts
// The parsed form of `.factory/`, after defaults are applied. Only features v0.1 runs appear here.

export type FactoryId = string; // x-sf.id: ^[a-z][a-z0-9]{0,7}$
export type DefinitionHash = string; // sha256 hex of the canonical JSON of FactoryDefinition

export interface FactoryDefinition {
  id: FactoryId;
  name: string;
  account: string; // name in user config
  repository: { owner: string; name: string };
  merge: { policy: "manual" | "auto"; target: string };
  limits: { workers: number; attempts: number };
  protectedPaths: string[]; // gitignore-style patterns; a change to one is marked at the gate
  checks: Record<string, CheckSpec>;
  roles: Record<string, Role>;
  foreman: string; // key in roles
  start: string; // first stage
  stages: Record<string, Stage>;
  suites: Record<string, BenchSuite>;
}

export interface CheckSpec {
  run: string; // shell line, run in the worktree
  timeoutMinutes: number;
  required: boolean;
}

export interface Role {
  name: string; // directory name under workers/
  kind: "foreman" | "triage" | "spec" | "implement" | "review" | "verify" | "custom";
  instructions: string; // Markdown body of worker.md
  harness: { type: string; model: string; effort?: string };
  guidance: { path: string; text: string }[]; // repository files put before the instructions
  secrets: string[]; // each is also the variable the agent gets
  permissions: Permissions;
  mcpServers: Record<string, McpServer>;
  skills: SkillRef[]; // worker-scoped skills first; a name appears once
  setupCommands: string[]; // from the role's runner
}

export interface Permissions {
  access: "read" | "write";
  unlisted: "deny" | "auto" | "ask";
  allow: string[];
  deny: string[];
}

export type McpServer =
  | { command: string; args?: string[]; env?: Record<string, string> }
  | { url: string; headers?: Record<string, string> };

/** `files` maps a path inside the skill to its text, so an applied definition is self-contained. */
export interface SkillRef {
  name: string;
  files: Record<string, string>;
}

export interface Stage {
  name: string;
  action: "work" | "merge";
  role: string;
  prompt: string; // file prompts are already read in
  inputs?: string;
  outputs?: string;
  checks: string[]; // keys in FactoryDefinition.checks, in run order
  attempts: number;
  gate?: Gate; // v0.1: at most one per stage
  to: Edge[]; // a plain `to: x` is one edge with outcomes ["done"]
}

export interface Gate {
  name: string;
  openOn: string[]; // worker outcomes that open it
  prompt: string;
  answers: string[];
}

export interface Edge {
  to: string; // stage name or "end"
  outcomes: string[];
  when?: string;
}

export interface BenchSuite {
  slug: string;
  name: string;
  stage: string;
  configurations: { name: string; overrides: Record<string, Role["harness"]> }[];
  tasks: BenchTask[];
}

export interface BenchTask {
  slug: string;
  title: string;
  prompt: string;
  successCriteria: string;
  baseCommit: string;
  hiddenChecks: Record<string, CheckSpec>;
}

export interface Problem {
  level: "error" | "warning";
  file: string; // relative to .factory/
  path: string; // JSON pointer inside the file, "" for the whole file
  message: string;
}

export type LoadResult =
  | { ok: true; definition: FactoryDefinition; hash: DefinitionHash; problems: Problem[] }
  | { ok: false; problems: Problem[] };

export interface Change {
  kind: "add" | "change" | "remove";
  path: string; // e.g. "roles.implementer.harness.model"
  before?: unknown;
  after?: unknown;
}

/** `secretEnv` maps a variable to a name in UserConfig.secrets. */
export interface Account {
  env: Record<string, string>;
  secretEnv: Record<string, string>;
}

// ~/.config/software-factories/config.yaml
export interface UserConfig {
  factories: { path: string }[];
  accounts: Record<string, Account>;
  trees: { path: string; accounts: string[] }[]; // the longest matching path applies; outside all, any account
  secrets: Record<string, { env: string } | { command: string[] }>;
  maxWorkers: number; // across all factories; default 3
  foremanModel?: { provider: string; modelId: string; secret: string };
  port: number; // default 7411
}
```

#### `packages/contracts/src/hc.ts`

```ts
export type AgentState = "idle" | "working" | "done" | "blocked" | "error";

/** The fields we use of hc's Terminal object. Names match hc's JSON. */
export interface HcTerminal {
  address: string;
  name: string | null;
  labels: Record<string, string>;
  cwd: string;
  state: "live" | "finished";
  status: { state: AgentState; kind?: string | null; msg?: string } | null;
  turn: number; // goes up when a turn is done, and also when the program blocks
  exit_code: number | null;
  signal: number | null;
  reason: string | null;
  created_ms: number;
  finished_ms: number | null;
}

export interface HcRunRequest {
  name: string; // 1-32 of a-z 0-9 - _
  cwd: string;
  labels: Record<string, string>;
  command: { argv: string[] } | { line: string };
  env: Record<string, string>; // never secret values
}

export type HcEvent =
  | { type: "snapshot"; terminals: HcTerminal[] } // first, and after every gap
  | { type: "changed"; terminal: HcTerminal; change: string } // created, status, turn, labels, or finished; `terminal` is complete. Status "done" comes before its "turn"
  | { type: "removed"; address: string };

export class HcError extends Error {
  readonly kind: string; // hc's data.kind, e.g. "name_taken", "not_found", "blocked"; "disconnected" when hc connect ended during the call
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** `terminal` is always an address. A name can point at someone else's terminal. */
export interface HcDriver {
  /** Always no_parent and no_notify, and never keep. */
  // After a "disconnected" error hc may still have started it: list by label before trying again.
  // argv[0] must be an absolute path, because hc takes a bare name as a template if one exists.
  run(request: HcRunRequest): Promise<HcTerminal>;
  list(labels: Record<string, string>, options?: { all?: boolean }): Promise<HcTerminal[]>;
  get(terminal: string): Promise<HcTerminal | undefined>;
  read(terminal: string, lines: number): Promise<string>;
  /** Types only if the status is "working"; otherwise rejects with "status_mismatch", "blocked", or "finished". */
  sendWhileWorking(terminal: string, text: string): Promise<{ turn: number }>;
  keys(terminal: string, keys: string[]): Promise<void>;
  interrupt(terminal: string): Promise<{ outcome: string }>;
  /** Resolves when the terminal is finished. Success if it already was. */
  kill(terminal: string): Promise<void>;
  rm(terminal: string): Promise<void>;
  /** Reconnects by itself; ends only when `signal` aborts. */
  events(labels: Record<string, string>, signal: AbortSignal): AsyncIterable<HcEvent>;
  close(): Promise<void>;
}
```

#### `packages/contracts/src/wt.ts`

```ts
export interface Worktree {
  branch: string;
  path: string;
  head: string; // full SHA
  dirty: boolean;
}

export type RebaseResult =
  | { status: "unchanged" | "rebased"; head: string }
  | { status: "conflict"; files: string[] }; // the driver has aborted the rebase

export type MergeResult =
  | { status: "merged"; targetHead: string }
  | { status: "target_moved" }
  | { status: "failed"; message: string }; // a failed commit, for example signing, throws WtError instead

export class WtError extends Error {
  readonly exitCode: number;
  readonly stderr: string;
  constructor(message: string, exitCode: number, stderr: string) {
    super(message);
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export interface WtDriver {
  /** Creates or adopts. `base` is used, and creation hooks run, only when the branch does not exist. Success does not prove that the hooks ran: a failed creation is adopted by the next call. */
  ensure(repo: string, branch: string, base: string): Promise<Worktree>;
  /** Undefined also when the worktree's directory is gone. */
  find(repo: string, branch: string): Promise<Worktree | undefined>;
  /** Commits everything not ignored. Returns the head, unchanged if there was nothing to commit. */
  commit(worktree: string, message: string): Promise<{ head: string; committed: boolean }>;
  rebase(worktree: string, target: string): Promise<RebaseResult>;
  /** Squash and fast-forward, without rebase or hooks, keeping the worktree. Loose changes would be included: the caller checks that it is clean. */
  merge(repo: string, branch: string, target: string, message: string): Promise<MergeResult>;
  /** Throws for a dirty worktree. An unmerged branch is kept. `removed` is false when nothing was removed. */
  remove(repo: string, branch: string): Promise<{ removed: boolean; branchKept: boolean }>;
  /** Read-only git. */
  resolve(repo: string, ref: string): Promise<string | undefined>;
  isAncestor(repo: string, ancestor: string, descendant: string): Promise<boolean>;
  /** Both report commits since the merge base, not uncommitted changes. */
  changedPaths(worktree: string, base: string): Promise<string[]>;
  diff(worktree: string, base: string): Promise<string>;
}
```

#### `packages/contracts/src/agent.ts`

```ts
import type { Account, Role } from "./definition.ts";
import type { LaunchMessage, RunId, RunResult } from "./work.ts";

export interface LaunchRequest {
  runId: RunId;
  role: Role;
  worktree: string;
  runDir: string; // absolute; the adapter writes its generated files here
  briefPath: string; // absolute
  sessionId: string; // UUID; the adapter resumes the session if its transcript exists, else starts it
  message: LaunchMessage;
  sfPath: string; // absolute path of the `sf` executable
  account: Account; // only `env` may be used, for example to find the transcript folder
}

export interface Launch {
  argv: string[]; // the agent's own command; the daemon puts `sf launch` before it
  env: Record<string, string>; // no secret values
  transcriptPath?: string;
}

export interface Direction {
  todos: { text: string; status: "pending" | "in_progress" | "completed" }[]; // best effort; often empty
  lastMessage?: string;
  recentTools: { name: string; summary: string; at: string }[]; // newest last, at most 10
  denied: { tool: string; input: string }[]; // refused by a permission rule; newest last, at most 10
}

export interface AgentAdapter {
  readonly harness: string; // matches Role.harness.type
  prepare(request: LaunchRequest): Promise<Launch>;
  /** Never throws: an unreadable transcript gives undefined. */
  direction(transcriptPath: string): Promise<Direction | undefined>;
  /** Whether the owner has trusted the main checkout; undefined when unknown or not needed. */
  isTrusted(repo: string, account: Account): Promise<boolean | undefined>;
}

/** `result.json` in the run directory, written by `sf report` with a rename. */
export interface ReportFile extends RunResult {
  runId: RunId;
  reportedAt: string;
}
```

#### `packages/contracts/src/work.ts`

```ts
import type { DefinitionHash, FactoryId } from "./definition.ts";

export type ItemId = string; // "sf-12"
export type RunId = string; // "sf-12/implement/2"
export type CheckRunId = string; // "sf-12/checks/3/test"

export type ItemStatus =
  | "queued" // waiting for a worker slot
  | "running" // a worker has the turn
  | "checking"
  | "waiting" // a gate is open
  | "merging"
  | "paused" // by the owner
  | "blocked" // the daemon cannot continue without the owner
  | "done"
  | "cancelled";

/** Reserved outcomes, allowed in every stage. All others come from the stage's edges and gate. */
export type ReservedOutcome = "needs_input" | "failed";

/** What a launch says to the agent: read the brief, report the result, or go on after a pause or a loss. */
export type LaunchMessage = "start" | "report" | "continue";

export interface RunResult {
  outcome: string;
  text: string; // Markdown, passed to later stages
}

export interface RunRecord {
  id: RunId;
  stage: string;
  attempt: number; // never reused within an item
  role: string;
  launch: number; // of the latest terminal, counted from 1
  terminal?: { name: string; address: string }; // of the latest launch
  sessionId: string;
  transcriptPath?: string;
  startedAt: string;
  endedAt?: string;
  result?: RunResult;
}

export interface CheckRecord {
  id: CheckRunId;
  check: string;
  commit: string;
  required: boolean;
  status: "running" | "passed" | "failed" | "timed_out";
  exitCode?: number;
  logPath: string; // absolute, as returned by Effects.ensureCheck
  startedAt: string;
  endedAt?: string;
}

/** "interrupted": a person stopped the turn. "not_started": no turn 30 seconds after launch. */
export type WorkerNeed = "permission" | "question" | "auth" | "error" | "interrupted" | "not_started" | "unknown";

/** What the owner must answer. Present exactly when the item needs the owner. */
export type Attention =
  | { kind: "gate"; key: string; stage: string; gate: string; prompt: string; answers: string[]; commit?: string; protectedPaths: string[] }
  | { kind: "prompt"; run: RunId; promptKind: WorkerNeed; screen: string; key?: string } // the worker's program needs the owner; the engine always sets `key`
  | { kind: "blocked"; reason: string };

/** The conversation document "sf.item" on the item's thread. */
export interface WorkItem {
  id: ItemId;
  factory: FactoryId;
  definition: DefinitionHash;
  title: string;
  body: string;
  status: ItemStatus;
  stage?: string;
  branch: string;
  base: string; // commit the branch started from
  worktree?: string; // set only after creation and its hooks succeeded
  head?: string;
  tries: Record<string, number>; // per stage, since the owner last intervened
  runs: RunRecord[];
  checks: CheckRecord[];
  attention?: Attention;
  controlSeq: number; // the next sf.control key is `c${controlSeq}`
  mergedAs?: string;
  bench?: { suite: string; task: string; configuration: string };
  createdAt: string;
  updatedAt: string;
}

export type ItemControl =
  | { type: "steer"; text: string }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "retry"; note?: string }
  | { type: "cancel" };

// Signals. Each names its pi-durable kind and key.
export interface RunSignal { runId: RunId; launch: number; ended: "reported" | "no_report" | "lost" } // "sf.run", key: `${runId}#${launch}`
export interface CheckSignal { id: CheckRunId; status: "passed" | "failed" | "timed_out"; exitCode?: number } // "sf.check", key: id
export interface GateSignal { answer: string; note?: string } // "sf.gate", key: Attention.key = `${stage}/${attempt}/${gate}`
export interface ControlSignal { control: ItemControl } // "sf.control", key: `c${controlSeq}`
export interface SlotSignal { granted: true } // "sf.slot", key: runId the first time the item queues, then `${runId}#${n}` with n counting its earlier queueings

/** Checkpoint of the task "sf.work-item". `stage` and `attempt` name the current pass. */
export type ItemCheckpoint =
  | { phase: "prepare" } // once without item.worktree: create it; once with it: start setup commands as check round 0
  | { phase: "awaitSetup"; pending: CheckRunId[] }
  | { phase: "enter"; stage: string; feedback?: string } // choose work or merge, count the try
  | { phase: "claimSlot"; stage: string; attempt: number; launch: number; message: LaunchMessage }
  | { phase: "dispatch"; stage: string; attempt: number; launch: number; message: LaunchMessage } // ensureRun
  | { phase: "awaitRun"; stage: string; attempt: number; launch: number; message: LaunchMessage }
  | { phase: "commitWork"; stage: string; attempt: number } // end the worker, release slot, commit, protected paths
  | { phase: "startChecks"; stage: string; attempt: number; then: "gate" | "integrate" }
  | { phase: "awaitChecks"; stage: string; attempt: number; round: number; then: "gate" | "integrate" }
  | { phase: "gate"; stage: string; attempt: number }
  | { phase: "awaitGate"; stage: string; attempt: number; key: string }
  | { phase: "route"; stage: string; attempt: number; outcome: string; note?: string }
  | { phase: "integrate"; stage: string; attempt: number } // rebase, verify the merge rule, merge
  | { phase: "cleanup"; outcome: "done" | "cancelled" }
  | { phase: "hold"; status: "paused" | "blocked"; reason: string; resumeAt: ItemCheckpoint };
```

#### `packages/contracts/src/engine.ts`

```ts
import type { DefinitionHash, FactoryDefinition, FactoryId } from "./definition.ts";
import type { JournalEvent } from "./journal.ts";
import type { Command, CommandResult, Live, RoomEntry } from "./protocol.ts";
import type { CheckRunId, CheckSignal, ItemId, LaunchMessage, RunId, RunSignal, WorkerNeed, WorkItem } from "./work.ts";
import type { MergeResult, RebaseResult, Worktree } from "./wt.ts";

/** Everything the engine can do to the world. Each call must be safe to repeat with the same input. */
export interface Effects {
  loadDefinition(hash: DefinitionHash): Promise<FactoryDefinition>;
  targetHead(factory: FactoryId): Promise<string>;
  /** Called only while item.worktree is unset. Removes what an earlier try left, then creates. */
  ensureWorktree(item: WorkItem): Promise<Worktree>;
  /** Writes the brief and starts the terminal for this launch number, unless one with that number exists, live or finished. */
  ensureRun(request: RunRequest): Promise<{ terminal: { name: string; address: string }; transcriptPath?: string }>;
  /** False when the worker is not working, or has already reported. Nothing was typed then. */
  steer(item: WorkItem, text: string): Promise<boolean>;
  /**
   * Presses keys for a prompt the owner answered. False when nothing was pressed, because the run's
   * latest terminal no longer shows the prompt that `key` names. Keys are in PROMPT_KEYS.
   */
  sendKeys(item: WorkItem, run: RunId, key: string, keys: string[]): Promise<boolean>;
  /** Interrupts the current turn if there is one, ends the worker's terminal, and waits until it is finished. */
  stopWorker(item: WorkItem): Promise<void>;
  /** Ends the item's running checks and waits until they are finished. Success if there are none. */
  stopChecks(item: WorkItem): Promise<void>;
  readResult(item: WorkItem, runId: RunId): Promise<{ outcome: string; text: string } | undefined>;
  /** Starts the check unless a terminal with this id exists, live or finished. The path is absolute. */
  ensureCheck(request: CheckRequest): Promise<{ logPath: string }>;
  checkTail(item: WorkItem, id: CheckRunId, lines: number): Promise<string>;
  /** Whether the worktree has changes that are not committed and not ignored. */
  isDirty(item: WorkItem): Promise<boolean>;
  commit(item: WorkItem, message: string): Promise<{ head: string }>;
  protectedChanges(item: WorkItem): Promise<string[]>;
  rebase(item: WorkItem): Promise<RebaseResult>;
  merge(item: WorkItem, message: string): Promise<MergeResult>;
  /** Kills the item's terminals. Removes the worktree only when the work is merged. */
  cleanup(item: WorkItem): Promise<void>;
  record(item: ItemId, event: JournalEvent): Promise<void>;
}

export interface RunRequest {
  item: WorkItem;
  runId: RunId;
  stage: string;
  attempt: number;
  launch: number;
  message: LaunchMessage;
  sessionId: string;
  feedback?: string; // failed check, conflict, or the owner's note
}

export interface CheckRequest {
  item: WorkItem;
  id: CheckRunId;
  line: string;
  timeoutMinutes: number;
}

export interface Engine {
  registerFactory(id: FactoryId): Promise<void>; // creates the room once
  applyDefinition(id: FactoryId, hash: DefinitionHash): Promise<void>;
  /** Runs a command id once; a repeat returns the first result. */
  execute(id: string, command: Command, by: "owner" | "foreman"): Promise<CommandResult>;
  signalRun(item: ItemId, signal: RunSignal): Promise<void>;
  signalCheck(item: ItemId, signal: CheckSignal): Promise<void>;
  /** Sets or clears the "prompt" attention. `key` names one prompt. Without a prompt it means: a turn is running. */
  noteWorker(item: ItemId, run: RunId, prompt?: { key: string; kind: WorkerNeed; screen: string }): Promise<void>;
  factories(): Promise<{ id: FactoryId; applied?: DefinitionHash }[]>;
  items(factory?: FactoryId, options?: { closed?: boolean }): Promise<WorkItem[]>;
  item(id: ItemId): Promise<WorkItem | undefined>;
  entries(where: { factory: FactoryId } | { item: ItemId }, limit: number): Promise<RoomEntry[]>;
  subscribe(listener: (message: Live) => void): () => void;
  resume(): void;
  close(): Promise<void>;
}
```

#### `packages/contracts/src/journal.ts`

```ts
import type { CheckRecord, ItemStatus, RunId } from "./work.ts";
import type { AgentState } from "./hc.ts";

/** One line of items/<item>/events.jsonl. Readers keep the first event of each key. */
export type JournalEvent = {
  v: 1;
  at: string; // ISO 8601
  key: string; // stable, e.g. "run:sf-12/implement/2#1:started"
} & (
  | { type: "item.created"; title: string }
  | { type: "item.status"; status: ItemStatus; stage?: string; reason?: string }
  | { type: "run.started"; run: RunId; launch: number; role: string; terminal: string; transcriptPath?: string }
  | { type: "run.ended"; run: RunId; outcome?: string; text?: string }
  | { type: "worker.status"; run: RunId; state: AgentState; kind?: string; turn: number }
  | { type: "check.started" | "check.ended"; check: CheckRecord }
  | { type: "commit"; head: string; message: string }
  | { type: "gate.opened"; gate: string; prompt: string; protectedPaths: string[] }
  | { type: "gate.answered"; gate: string; answer: string; note?: string }
  | { type: "message"; from: "owner" | "daemon"; to: "worker"; text: string; delivery: "sending" | "sent" | "refused" | "unconfirmed" }
  | { type: "merged"; target: string; commit: string }
);

export interface Journal {
  append(item: string, event: JournalEvent): Promise<void>;
  read(item: string, after?: number): Promise<{ events: JournalEvent[]; next: number }>; // byte offsets
}
```

#### `packages/contracts/src/protocol.ts`

```ts
import type { Direction } from "./agent.ts";
import type { DefinitionHash, FactoryId } from "./definition.ts";
import type { JournalEvent } from "./journal.ts";
import type { ItemControl, ItemId, WorkItem } from "./work.ts";

export type Command =
  | { type: "work.create"; factory: FactoryId; title: string; body: string }
  | { type: "item.control"; item: ItemId; control: ItemControl }
  | { type: "gate.answer"; item: ItemId; key: string; answer: string; note?: string } // owner only
  | { type: "prompt.answer"; item: ItemId; run: string; key?: string; keys: string[] } // owner only; key: Attention.key, so that a newer prompt is not answered by mistake
  | { type: "room.say"; factory: FactoryId; item?: ItemId; text: string } // with item: a thread; text may be a slash command
  | { type: "definition.apply"; factory: FactoryId; hash: DefinitionHash }; // owner only

export type CommandResult =
  | { ok: true; item?: ItemId }
  | { ok: false; error: "not_found" | "invalid" | "stale" | "not_allowed"; message: string };

/** The keys the owner may send from a room. For anything else, attach to the terminal. */
export const PROMPT_KEYS = ["enter", "esc", "tab", "up", "down", "left", "right", "1", "2", "3", "4", "5", "6", "7", "8", "9", "y", "n"];

/** An entry in a room or thread, as the UI shows it. */
export interface RoomEntry {
  id: number;
  at: string;
  from: "owner" | "foreman" | "daemon" | "worker";
  text: string;
  item?: ItemId;
}

export interface FactoryView {
  id: FactoryId;
  name: string;
  path: string;
  applied?: DefinitionHash;
  foreman: boolean; // a model credential is configured
}

/** What the server shows that neither the engine nor the journal knows. The daemon runtime implements it. */
export interface Views {
  factories(): Promise<FactoryView[]>;
  direction(item: WorkItem): Promise<Direction | undefined>;
  /** Commits since the merge base. "" when the worktree is gone. */
  diff(item: WorkItem): Promise<string>;
  /** Only "factory" and "direction" messages. The engine sends the others. */
  subscribe(listener: (message: Live) => void): () => void;
}

// HTTP. Every request needs the token: cookie `sf_token`, or `Authorization: Bearer`.
//   GET  /api/state                          -> StateResponse
//   GET  /api/items/:id                      -> ItemResponse
//   GET  /api/items/:id/events?after=<n>     -> { events: JournalEvent[]; next: number }
//   GET  /api/items/:id/diff                 -> text/plain
//   GET  /api/items/:id/checks/:n/:check     -> text/plain
//   GET  /api/factories/:id/entries?limit=<n> -> { entries: RoomEntry[] }
//   POST /api/commands   CommandRequest      -> CommandResult (200, also when ok is false)
//   POST /api/login-codes                    -> { code: string }, valid for one GET /login
//   GET  /login?code=<one-time code>         -> sets the cookie, redirects to /
//   WS   /api/live                           -> Live messages, server to client only
export interface StateResponse { factories: FactoryView[]; items: WorkItem[] } // open items, and those closed in the last 7 days
export interface ItemResponse { item: WorkItem; entries: RoomEntry[]; direction?: Direction; attach?: string }
export interface CommandRequest { id: string; command: Command }

export type Live =
  | { type: "hello"; state: StateResponse } // first message on every connection
  | { type: "factory"; factory: FactoryView }
  | { type: "item"; item: WorkItem }
  | { type: "entry"; factory: FactoryId; entry: RoomEntry }
  | { type: "event"; item: ItemId; event: JournalEvent }
  | { type: "direction"; item: ItemId; direction: Direction };
```

### The work item state machine

Phases of the task `sf.work-item`. Each does one effect, then commits the next checkpoint and the change to the item document together.

| Phase | Does | Next |
|---|---|---|
| `prepare` | if `item.worktree` is unset: `ensureWorktree`, then commits the path. If it is set: ensures each setup command as a check of round 0 | `prepare` again, then `awaitSetup` |
| `awaitSetup` | waits for `sf.check` | `enter` start stage; any failure: `hold` blocked |
| `enter` | merge stage: go to `integrate`. Otherwise, if `tries` reached the limit, `hold` blocked; else count the try and take the next attempt number | `claimSlot` |
| `claimSlot` | takes a slot in `sf.daemon`, or queues and waits for `sf.slot` | `dispatch` |
| `dispatch` | `ensureRun` with the launch number | `awaitRun` |
| `awaitRun` | waits for `sf.run`. `reported`: continue. `no_report`: `stopWorker`, then `dispatch` with the next launch number and the message `report`; if this launch was already that, `hold`. `lost`: `dispatch` with the next number and the message `continue`, or `report` if this launch was that | `commitWork` |
| `commitWork` | `stopWorker`; releases the slot and grants it to the next in the queue. `needs_input` or `failed`: `hold` with the worker's text. For a `read` role, if `isDirty`: `hold` with `resumeAt` this phase, and the changes stay loose. Otherwise `commit` | `startChecks` |
| `startChecks` | skips checks that already passed on this commit; starts the rest as a new round (see "Check rounds") | `awaitChecks` |
| `awaitChecks` | waits for all. A required failure: `enter` the same stage with feedback (from `integrate`: the implementing stage, see below) | `gate` or `integrate` |
| `gate` | if the outcome is in `openOn`, sets `attention` | `awaitGate`, else `route` |
| `awaitGate` | waits for `sf.gate`; if the note is not empty it becomes feedback. Any answer resets `tries` | `route` |
| `route` | follows the edge for the outcome; the run's text becomes feedback when the target stage has run before | `enter`, or `cleanup` at `end` |
| `integrate` | holds the factory's merge lock. Applies the merge rule of ADR 0023. A branch that holds more than the recorded change: `hold` blocked. `target_moved`: rebase again. Conflict: feedback to the implementing stage. `failed`: `hold` blocked | `startChecks`, `route` with `done`, or `enter` |
| `cleanup` | `Effects.cleanup`; sets `done` or `cancelled` | terminal |
| `hold` | waits for `sf.control` | `resumeAt`, or `cleanup` |

The **implementing stage** is the last stage with a `write` role that the item passed through.

**Controls** are read in every waiting phase, because each wait also lists the key `c<controlSeq>`; reading one raises `controlSeq`.

| Control | Effect |
|---|---|
| `steer` | types the text if the worker is working, then waits on the same event key again. Otherwise nothing is typed, and the thread says so and names `/retry` |
| `pause` | `stopWorker`, releases the slot, goes to `hold`. In `awaitChecks`, checks finish but nothing follows |
| `resume` | leaves `hold` at `resumeAt`. After a pause of a run, that is `claimSlot`, then `dispatch` with the next launch number and the message `continue` |
| `retry` | in every phase that accepts it: `stopWorker`, then `stopChecks`. Checks that were running are recorded as `failed` without an exit code. Resets `tries`, enters the stage again with the note as feedback |
| `cancel` | goes to `cleanup`. An unmerged branch and its worktree are kept, and the thread says where |

`integrate` does not wait, so a control sent during a merge is read afterwards.

**Failed effects.** If an effect rejects, the phase goes to `hold` with status `blocked` and the error's message, and `resumeAt` is the same phase. The phase must catch the rejection: the owner can act on a held item, but not on a task that has ended.

**Check rounds.** The records of a round, with their commit, are committed to the item before its first check starts. A round number therefore belongs to one commit, also when starting a check fails and the owner retries. Otherwise a pass on an old commit could count for a new one. The simplest way: `startChecks` commits the records and goes to `awaitChecks`, and `awaitChecks` calls `ensureCheck` for each record that is still `running` before it waits. `logPath` is filled in from the first `ensureCheck`; until then it is `""`. The same holds for setup rounds.

**A read role that left changes.** The daemon does not commit or delete them. The reason names the worktree. The owner cleans it and uses `/resume`, which looks again, or `/retry`, which starts another attempt and stops here again if the worktree is still dirty.

**Answering a prompt.** `prompt.answer` is handled by `Engine.execute`, not by the task, because the task keeps waiting for the run. The engine:

1. refuses with `not_allowed` if the sender is not the owner, and with `invalid` if `keys` is empty or has a key outside `PROMPT_KEYS`;
2. refuses with `stale` if the item has no `prompt` attention, or the command's `run` or `key` differs from it. `/keys` takes both from the current attention;
3. records the command id, then calls `sendKeys`. A repeat of the id never presses keys again;
4. returns `stale` if `sendKeys` gave false, and says in the thread which keys were sent if it gave true.

If `sendKeys` rejects, the command returns `not_allowed` with the message, and the item is not blocked. The attention is not cleared here; the supervisor clears or replaces it when the worker's status changes.

**Options of the engine.** `openEngine({ file, effects, now, maxWorkers?, beforePhase? })`. `maxWorkers` comes from user config and defaults to 3. `beforePhase` runs before each phase and exists only for the crash test.

**Crash repair.** On start, an item whose task is `faulted` is set to `blocked`. `retry` creates a new task from the item document.

### Matching hc to signals

The supervisor turns hc events into signals. It keeps no state that recovery cannot rebuild.

| hc says | Condition | Signal or call |
|---|---|---|
| status `done` | `turn` above 0, `result.json` for the run exists | `sf.run` `reported` |
| status `done` | `turn` above 0, no result after 5 seconds | `sf.run` `no_report` |
| status `idle` | `turn` above 0, `result.json` for the run exists | `sf.run` `reported` |
| status `idle` | `turn` above 0, no result, and `done` was not seen since the worker last started `working` | `noteWorker` `interrupted` with the screen |
| status `idle` or none | `turn` 0, 30 seconds after launch | `noteWorker` `not_started` with the screen |
| status `blocked` | | `noteWorker` with hc's `kind` (or `unknown`) and the screen |
| status `working` | | `noteWorker` cleared |
| status `error` | | `noteWorker` with kind `error` |
| worker `finished` | result exists | `sf.run` `reported` |
| worker `finished` | no result, and not ended by `stopWorker` | `sf.run` `lost` |
| check `finished` | hc's `reason` is `holder_lost`, `stopped_by_restart`, `server_stop`, or `host_shutdown` | terminal removed; the next comparison runs the check again |
| check `finished` | any other reason | log saved first, then `sf.check` by exit code |
| check past its limit | | kill, then `sf.check` `timed_out` |

hc sends `status` and `turn` as two events, and the first still carries the old `turn`. The supervisor therefore evaluates the table on every event and every snapshot, not only on status changes.

**The key of a prompt** is `<run>#<launch>/<turn>/<kind>`. `turn` rises each time the program blocks, so each prompt has its own key. `sendKeys` compares it with the terminal's present launch, status, and `turn`, and presses nothing if they differ. It handles one call per terminal at a time, and after pressing it waits up to one second for the status to change. A second click therefore finds a different status, and does not answer the next prompt. If the status has not changed, for example after `down`, it calls `noteWorker` with the same key and the new screen.

`noteWorker` without a prompt must be called whenever a launch starts `working`, because the engine learns from it that the launch had a turn.

Each launch is a new terminal, so `turn` starts at 0 and needs no stored baseline. Every lookup and the event subscription filter on `sf.state` (ADR 0024). The supervisor looks only at the terminal with the latest `sf.launch` of the run. `turn` alone never means finished, because it also rises on `blocked`.

A finished session stays `done`, also after attach and detach (R9). `idle` after a turn therefore means that a person interrupted it, also after a daemon restart. If the worker had already reported, the run is over and nobody is asked.

A run that is `lost` twice in a row without a turn between goes to `hold`.

### Launching Claude Code

The full command, as rendered in spike S3 (`spikes/claude-launch/render.ts`), with `sf launch` in front:

```sh
<state>/bin/sf launch --account <name> [--secret <NAME>]... -- \
  claude --model <m> [--effort <e>] --permission-mode <mode> \
  --session-id <uuid> | --resume <uuid> \
  --setting-sources "" --settings <runDir>/settings.json \
  --mcp-config <runDir>/mcp.json --strict-mcp-config \
  --append-system-prompt-file <runDir>/instructions.md \
  --plugin-dir <runDir>/plugin -- "<message>"
```

- **Paths.** `<state>/bin/sf` is `statePaths(env).sf`, given to the adapter as `sfPath`. It is absolute, so an hc template cannot take its place. `sf launch` finds `claude` on `PATH` and replaces itself with the absolute path.
- **Message.** The adapter writes the text for `start`, `report`, and `continue`. Each names the run and the brief file. The brief does not contain it.
- **Secrets.** One `--secret <NAME>` for each of `role.secrets`. The daemon adds them, because it adds `sf launch`.
- **`<state>/bin/sf`** is a shell script that sets `SF_STATE_DIR` and `SF_CONFIG_DIR` to the daemon's own directories, then runs the CLI with the Node binary's absolute path and all arguments. The daemon also passes `Launch.env` to hc.
- **Always denied,** in every mode: `git commit`, `git push`, `git merge`, `wt`, `hc`, `sf` (as `Bash(sf *)`), and the daemon's files. The rule for `sf` does not match `<state>/bin/sf`, which must stay usable for the report. There, the CLI itself refuses all but `report`, because `sf launch` has set `SF_WORKER=1`.
- **`.env` files.** Denied by name, anywhere: `.env`, `.env.local`, `.env.*.local`, `.env.development`, `.env.production`, `.env.staging`, `.env.test`. A pattern such as `.env.*` would also refuse `.env.example`, and a deny rule cannot have exceptions. A repository with other names adds them to its roles' `deny`.
- **Reporting.** The brief prints `<state>/bin/sf report <run> --outcome <word> <<'EOF'`. The allow rule must match exactly this form.
- **Mode.** `unlisted: deny` is `dontAsk`, `auto` is `auto`, `ask` is `acceptEdits` for `write` and `manual` for `read`.
- **Settings file.** The allow and deny rules, `autoMemoryEnabled: false`, `disableBundledSkills: true`, and `env.CLAUDE_CODE_ENABLE_TODO_TOOLS: "1"`.
- **Skills.** Written to `<runDir>/plugin/skills/<name>/SKILL.md`. No manifest is needed. They load as `plugin:<name>`.
- **MCP tools** must be allowed by name, as `mcp__<server>__<tool>`.
- **The last `--`** must stay, because `--mcp-config` takes several values.
- **Transcript.** `<config>/projects/<slug>/<session-id>.jsonl`. `<config>` is the account's `CLAUDE_CONFIG_DIR`, or `~/.claude`. `<slug>` is the real absolute path of the worktree with every character that is not a letter or digit replaced by `-`. A slug over 200 characters is cut and hashed, so if the file is not there, look for the session id in every folder under `projects`.
- **Plan list.** Rebuilt from `TaskCreate` and `TaskUpdate` calls. The variable that enables them is undocumented. If they are absent, `todos` is empty and nothing else changes.
- **Refusals.** Entries with `toolDenialKind: "permission-rule"` become `denied`.

### The brief

`brief.md` has these parts in this order: run id, work item title and body, the stage's prompt, `inputs`, the text reported by the latest run of each earlier stage, feedback, the allowed outcomes with each edge's `when`, and the exact `sf report` command. It is written again for each launch, with `outcomes.json` beside it: a JSON array of the outcomes this run may report, `needs_input` and `failed` included. Role instructions and guidance are not in the brief; they go to the agent as its system prompt addition.

### Slash commands

`/work <title>` (further lines are the body), `/ls`, `/show <item>`, `/say <item> <text>`, `/answer <item> <answer> [note]`, `/keys <item> <key>...` (keys from `PROMPT_KEYS`), `/pause <item>`, `/resume <item>`, `/retry <item> [note]`, `/cancel <item>`, `/help`. In a thread, the item is implied. `Engine.execute` parses the text of `room.say`: a slash command runs as that command, other text in a thread becomes `steer`, and other text in a room goes to the foreman or gets the list of commands.

## 5. Work packages

Each is one Sonnet worker's task. `P` stands for the Node path prefix `PATH=/Users/bpallam2/.nvm/versions/node/v24.20.0/bin:$PATH`. Every check command must exit 0 in the package's worktree, and the orchestrator runs it again itself. No package edits the root `package.json`, the lockfile, or `packages/contracts` except WP-00.

| Id | Goal | Owns | Needs | Wave | State |
|---|---|---|---|---|---|
| WP-00 | Workspace scaffold and contracts | root files, `packages/contracts`, a stub `package.json` in every package | none | 0 | merged, `60c3885` |
| WP-01 | Load, validate, compare definitions | `packages/definition` | 00 | 1 | merged, `a10a0ea` |
| WP-02 | hc driver | `packages/hc` | 00, S2 | 1 | merged, `48ba2ec` |
| WP-03 | wt driver | `packages/wt` | 00, S4 | 1 | merged, `4edbbc2` |
| WP-04 | Engine: task and documents | `packages/engine` | 00, S1 | 2 | merged, `9a6414a` |
| WP-05 | Agent adapters, `sf report`, `sf launch` | `packages/agents` | 00, 01, S3 | 2 | merged, `87101aa` |
| WP-06 | Journal, paths, briefs | `packages/journal` | 00 | 2 | merged, `058c543` |
| WP-07 | Effects, supervisor, recovery | `packages/daemon/src/runtime`, `packages/daemon/test/runtime` | 01 to 06 | 3 | merged, `40fb6d0` |
| WP-08 | HTTP and WebSocket server | `packages/daemon/src/server`, `packages/daemon/test/server` | 00 | 3 | merged, `19ea613` |
| WP-09 | Web app | `packages/web` | 00 | 3 | merged, `9307b8f` |
| WP-10 | CLI, startup, launchd | `packages/cli`, `packages/daemon/src/main.ts` | 07, 08 | 4 | merged, `57bd3e4` |
| WP-11 | End-to-end and crash tests | `e2e` | 10 | 5 | open |
| WP-12 | This repository's factory, and the demo | `.factory`, `docs/plan/DEMO.md` | 09, 10 | 5 | factory in progress, demo open |
| WP-13 | Foreman agent | `packages/engine/src/foreman`, `packages/engine/test/foreman` | 04, 10 | 6 | open |
| WP-14 | Benchmarks | `packages/daemon/src/bench`, `packages/daemon/test/bench`, `.factory/benchmarks` | 11, 12 | 6 | open |

Fixes to merged packages:

| Id | Goal | State |
|---|---|---|
| FU-01 | Prompt keys and `Views` from the contracts, in the server and the page | merged, `f34d432` |
| FU-02 | The worker mark, denied `sf` commands, stub scripts per stage | merged, `7170b16` |
| FU-03 | Exports `factoryId` and `setupChecks`, without the runtime's copies | merged, `b0fd289` |
| FX-01 | The findings of the runtime review R1, except the two known limits in section 7 | in progress |

WP-11 starts after FX-01 is merged. The text in sections 3 and 4 that comes from ADRs 0023 and 0024 is true of the code once FX-01 is merged.

No wave has more than three workers, which is the owner's usual limit. Within a wave all packages run in parallel. WP-07 may start before WP-08 and WP-09 finish. v0.1's demo is complete after wave 5; wave 6 adds the foreman and benchmarks and can be cut without changing anything else.

### WP-00: workspace scaffold and contracts

- **Goal.** Create the workspace so that every later package can be built alone.
- **Do.** `.nvmrc` (`24.20.0`), root `package.json` with workspaces `packages/*` and scripts `typecheck` and `test` that run in all workspaces, one strict `tsconfig.base.json` with `erasableSyntaxOnly`, `.config/wt.toml` left absent. A `package.json` for every package in section 2, with all dependencies from ADR 0003 already declared at exact versions and installed, so no later package touches the lockfile. A placeholder `src/index.ts` and one trivial test in each. The contracts from section 4, verbatim.
- **Check.** `P npm ci && P npm run typecheck && P npm test`
- **Accept.** The check passes from a clean clone. Each package's `exports` points at `./src/index.ts`, and `@sf/daemon` also exports `./runtime`, `./server`, `./main`, `./bench`. A type-level test in contracts constructs one value of each exported union.
- **Out of scope.** Any behavior. `spikes/` stays outside the workspaces.

### WP-01: definition

- **Goal.** Turn `.factory/` into a `FactoryDefinition` or a list of `Problem`s.
- **Do.** `loadDefinition(source): Promise<LoadResult>`, where `source` lists and reads files by path from the repository root, so it works on a commit or a directory; sources for both. It reads `.factory/` and the guidance files. `checkAccount(config, account, dir)` returns a `Problem` or nothing and applies the tree rule of ADR 0022. `diffDefinitions(before, after): Change[]`. `loadUserConfig(dir)` and `registerFactory(dir, path)`, which keeps comments in the file. Copy the spec's schemas with `LICENSE` and a `SOURCE` file naming commit `131a6e04ef01c287967a0470a55a9cf48b05b907`. Write `x-sf.schema.json`.
- **Check.** `P npm run typecheck -w @sf/definition && P npm test -w @sf/definition`
- **Accept.** The section 3 example loads with no errors; keep it as a test fixture. One failing fixture per cross-file rule and per unsupported feature, each asserting file and path of the problem. Duplicate YAML keys are rejected. Symlinks are not followed. The hash does not change with key order or comments, and does change with a guidance file. `checkAccount` has tests for: a work-only tree, a personal-only tree, a nested tree, no tree, a symbolic link into a tree, a sibling whose name starts with the tree's name, an unknown account.
- **Out of scope.** Imports and `extends`, applying, and printing.

### WP-02: hc driver

- **Goal.** Implement `HcDriver`.
- **Do.** Start from `spikes/hc-driver` and its report. Two `hc connect` children, one for calls and one for events, each restarted with a short delay when it exits. A reconnect of the event child yields a new `snapshot`.
- **Check.** `P npm run typecheck -w @sf/hc && P npm test -w @sf/hc`
- **Accept.** Against real hc, with only terminals labelled `sf.test=<random>` and removed afterwards: run, read, and exit code; `name_taken` as `HcError`; a finished terminal is found by label; `env` reaches the program; a terminal outlives the Node process that started it; killing the event child loses no final state; a finished terminal appears in the first snapshot; `sendWhileWorking` to a program without that status types nothing. Unit tests use a fake `hc connect` script.
- **Out of scope.** Remote machines, `--keep`, attaching.
- **Spike here.** R1.

### WP-03: wt driver

- **Goal.** Implement `WtDriver`.
- **Do.** Start from `spikes/wt-driver` and its report. Pass the commit message through an environment variable read by `commit.generation.command`, as the spike does. Apply the hook rule of ADR 0023.
- **Check.** `P npm run typecheck -w @sf/wt && P npm test -w @sf/wt`
- **Accept.** In throwaway repositories: `ensure` twice gives the same path; a deleted worktree directory is recovered; `commit` with nothing to commit returns the same head; a conflict returns the files and leaves no rebase open; a moved target gives `target_moved` and leaves the target alone; a merge of two commits lands one commit with the given message; `remove` twice succeeds; a signing failure is a `WtError` whose message says so; a `.config/wt.toml` written on the branch never runs.
- **Out of scope.** Remotes, pull requests, choosing the worktree directory.
- **Spike.** R2, settled.

### WP-04: engine

- **Goal.** Implement `Engine` on pi-durable, with the state machine above.
- **Do.** Follow the S1 report's "Rules for writing durable tasks". Documents `sf.daemon`, `sf.factory`, `sf.item`; signals from `work.ts`; slash commands. `openEngine` with the options above. Room and thread messages are `write` submissions of kind `sf.message` with no `model` field.
- **Check.** `P npm run typecheck -w @sf/engine && P npm test -w @sf/engine`
- **Accept.** With fake `Effects`: the golden path of the example definition ends in `done`; a failed check returns to `implement` with feedback and no transition is taken, whatever outcome was reported; the attempt limit blocks; each control works in each waiting phase; `stopWorker` comes before `commit` and before the next launch; a lost run gets a new launch number and a new signal key; a gate answered twice counts once; the same command id twice creates one item; two items with one slot run one after the other; an effect that rejects gives a `blocked` item, and `resume` tries it again; a crash during `ensureWorktree` calls it again, and one after it does not; `/keys` and `prompt.answer` press the keys once, and refuse a foreman, an unknown key, an old prompt, and a repeated id; a read role's loose changes are not committed, and `resume` goes on once they are gone; `/retry` in `awaitChecks`, and `/retry` after `/pause` there, stop the old checks before the new worker starts; after one check of a round fails to start and the owner retries, a pass from the old round does not count for the new commit. A crash test runs the golden path in a child process, sends SIGKILL at every phase, reopens, and reaches the same end with no effect started twice under a different id.
- **Out of scope.** Real drivers, the foreman, migrations beyond one tested example.
- **Spike here.** R3.

### WP-05: agent adapters

- **Goal.** Launch Claude Code from a role with no manual setup, and take its result.
- **Do.** The `claude-code` adapter from `spikes/claude-launch` and its report, following ADR 0019 and "Launching Claude Code" above. The `stub` adapter: a Node script that reads the brief, carries out the lines after `stub:` in the work item's body (`write <file> <text>`, `sleep <s>`, `report <outcome> <text>`, `exit <code>`), and ends. A script may be for one stage or one attempt; see WP-11. `writeReport(runDir, ...)` for `sf report`, which rejects an outcome not listed in the run's `outcomes.json` and writes what `readResult` of `@sf/journal` reads. `launch(config, options, argv)` for `sf launch`, with the five steps of ADR 0022; it uses `checkAccount` from `@sf/definition`. The direction parser. The parser is tested on `spikes/claude-launch/samples/session.jsonl`, copied as a fixture.
- **Check.** `P npm run typecheck -w @sf/agents && P npm test -w @sf/agents`
- **Accept.** Rendered files and arguments for the four example roles match snapshots. No secret value appears in any rendered file, argument, or `env`. `--resume` is used exactly when the transcript exists. A damaged transcript gives `undefined`. With a fake program in place of `claude`, `launch` shows that inherited `ANTHROPIC_*` and `CLAUDE*` variables are gone, that the account's are set, and that a wrong tree or unknown account starts nothing. The report shows, from at most six manual Haiku sessions, that R4 to R6 and R9 are settled.
- **Out of scope.** Codex and other agents. Automated tests must not start a model session.
- **Spike.** R4, R5, R6, and R9, settled.
- **Follow-up,** done in FU-02. Set `SF_WORKER=1` in `launch`; deny `Bash(sf *)`; replace the `.env.*` rule with the names above; stub scripts per stage and attempt.

### WP-06: journal and files

- **Goal.** Own every path and file in the state directory except the SQLite file.
- **Do.** `statePaths(env)`, `Journal`, `writeBrief(...)` as described above, `saveDefinition` and `readDefinition`, `readResult`, token creation, and the daemon lock.
- **Check.** `P npm run typecheck -w @sf/journal && P npm test -w @sf/journal`
- **Accept.** Files are written by rename, directories are 0700, and the token is 0600. A half-written last journal line is skipped. A repeated key is returned once. A lock held by a dead process is taken over; one held by a live process is refused with its pid. A brief for a third attempt matches a snapshot.
- **Out of scope.** Rotation and clean-up of old items.

### WP-07: daemon runtime

- **Goal.** Connect the engine to hc, wt, agents, and files.
- **Do.** `createEffects(...)`, the supervisor table above, and the recovery of ADR 0016, including the 60 second comparison. Use `createHcDriver()`, `wtDriver`, and the exports of `@sf/journal`. `ensureWorktree` calls `remove`, rejects if the branch was kept, then calls `ensure`. `merge` checks that the worktree is clean first and compares the trees afterwards. After a `run` that fails with `disconnected`, list by label before starting again. Start agents by the absolute `statePaths(env).sf`, with `--account` from the definition and one `--secret` for each of `role.secrets`, and pass `Launch.env` to hc. Start checks with `SF_WORKER=1`. If `transcriptPath` is absent, which happens on the first launch in a worktree with a very long path, there is no direction for that launch. Write check logs to `items/<item>/checks/<n>-<check>.log` and return the absolute path. Role and check names are not safe for terminal names; replace other characters and cut to 32, and look up by label.
- **Also do.** `createViews(...)`, which implements `Views` from `@sf/contracts`. `factories()` joins user config, the applied definition, and `Engine.factories()`; a changed view is sent as a `factory` message by the 60 second comparison. While a worker is `working`, its direction is read again at most every two seconds, and only if the transcript's size changed.
- **Check.** `P npm run typecheck -w @sf/daemon && P npm test -w @sf/daemon -- test/runtime`
- **Accept.** With fake drivers: every row of the supervisor table and of ADR 0016's recovery table has a test. `ensureRun` called twice with one launch number starts one worker, also when the first has finished. Every worker's command starts with `sf launch --account` and names each of the role's secrets. No secret value reaches hc. A steering message to a worker that is not working is refused and types nothing; one interrupted by a crash becomes `unconfirmed`. A dialog under status `done`, and one with no status, never receive typed text. `done` followed by a separate `turn` event gives one `reported`. A failed creation hook is run again on the next try, and loose files or a kept branch reject. A dirty worktree is not merged. `sendKeys` answers a prompt; two calls with one key press once; a call with the key of an earlier prompt presses nothing. `stopChecks` returns only when the checks are finished. `Views` has a test per method, and `diff` gives "" for a merged item. A disallowed account gives a blocked item and no terminal.
- **Out of scope.** HTTP, startup order.

### WP-08: server

- **Goal.** Serve the protocol in `protocol.ts` over any `Engine`.
- **Do.** `startServer({ engine, journal, views, webDir, token, port })` with `node:http` and `ws`. ADR 0014's rules. Static files from `packages/web/dist`. Also `mock.ts`: the same server over scripted data, for WP-09.
- **Check.** `P npm run typecheck -w @sf/daemon && P npm test -w @sf/daemon -- test/server`
- **Accept.** Each route has a test. A missing token, a foreign `Origin`, and a foreign `Host` are each refused, on HTTP and WebSocket. The login code works once. A slow client is disconnected rather than buffered without limit.
- **Out of scope.** TLS and remote access.
- **Follow-up,** done in FU-01. Import `Views` from `@sf/contracts` instead of defining it. Accept an optional string `key` in `prompt.answer`.

### WP-09: web app

- **Goal.** One page where the owner sees what needs them and answers it.
- **Do.** Preact and Vite. Left: factories, and items with those needing the owner first. Middle: the room, or the item's thread with its input box. Right, for an item: timeline, checks with logs, diff, direction, and the attach command with a copy button. Gate and prompt answers are buttons. Reconnect with a full `hello`.
- **Check.** `P npm run typecheck -w @sf/web && P npm test -w @sf/web && P npm run build -w @sf/web`
- **Accept.** State handling is a pure function from `Live` messages to view state, with tests. Terminal and agent text is rendered as text, never as HTML. Every action works by keyboard. The worker checks each screen against the mock server and lists in the report what was looked at.
- **Out of scope.** Editing definitions, themes, phone layout.
- **Note.** WP-08's mock is built at the same time. Until it is merged, use recorded `Live` messages in the test folder.
- **Follow-up,** done in FU-01. Send `attention.key` with `prompt.answer`.

### WP-10: CLI and startup

- **Goal.** The `sf` command, and a daemon that starts, stops, and is kept alive.
- **Do.** `packages/daemon/src/main.ts` follows ADR 0016's start order, with `acquireLock` from `@sf/journal`. It passes `maxWorkers` from user config to `openEngine`, and connects `createEffects`, `createViews`, and `startServer`. `sf ui` gets a code from `POST /api/login-codes` and opens `http://127.0.0.1:<port>/login?code=<code>`. `sf validate` also calls `factoryIdProblem` and `checkAccount`. The daemon writes `statePaths(env).sf`, as described in "Launching Claude Code", at every start and before it starts any worker. The CLI's entry stays `packages/cli/src/main.ts`, which `bin` names. Commands: `register`, `trust`, `validate`, `plan`, `apply`, `work`, `ls`, `show`, `say`, `answer`, `keys`, `pause`, `resume`, `retry`, `cancel`, `attach`, `ui`, `report`, `launch`, and `daemon run|install|uninstall|status|pid|logs`. `--json` on every reading command. `install --print` shows the LaunchAgent without writing it.
- **Check.** `P npm run typecheck -w @sf/cli && P npm test -w @sf/cli`
- **Accept.** The LaunchAgent text matches a snapshot and holds an explicit `PATH`. `validate`, `trust`, `report`, and `launch` work with no daemon. Other commands say how to start it. `trust` starts Claude Code through `sf launch`. `apply` refuses an untrusted checkout, an account that is not allowed there, and uncommitted `.factory/` changes. A second daemon refuses to start. A state directory whose path has a space is refused, because the report command would break. `bin/sf` works with an empty `PATH` and with no `SF_*` variable, from any directory, and uses the daemon's directories. With `SF_WORKER` set, every command except `report` is refused before it reads the token or calls the daemon; the test goes through the CLI's own command table, so a new command is covered. Tests remove `SF_WORKER` from the environment of the commands they start, because this repository's own workers and checks have it set. Installing on the owner's machine is a manual step that the owner runs.
- **Out of scope.** Linux services, shell completion.
- **Spike here.** R7.

### WP-11: end-to-end and crash tests

- **Goal.** Prove the whole system without a model.
- **Do.** Real hc, wt, SQLite, and HTTP, with the stub agent, in a throwaway repository, state directory, and hc session. Drive it through the API.
- **Stub scripts.** The fixture uses the stages of the section 3 example, with the stub as every role's harness. A work item's body holds one script per stage, and per attempt where they differ. The most specific one for the run is used:

  ```text
  stub plan:
  report done The plan.
  stub implement:
  write a.txt good
  report done Changed a.txt.
  stub implement/1:
  write a.txt bad
  report done Changed a.txt.
  stub review:
  report approve Looks right.
  ```

  A script ends at the next `stub` line or the next heading of the brief. `stub:` alone fits every stage.
- **Check.** `P npm run e2e`
- **Accept.** Tests for: the golden path; a check that fails once and then passes; a reviewer who asks for changes; a merge conflict; a target that moves after approval, with checks run again; `needs_input`; cancel; an account that is not allowed in the repository's tree; a stub that runs `<state>/bin/sf answer` and is refused, with the gate still open. Nothing is written to the owner's state or config directory. The crash test sends SIGKILL to the daemon at ten points spread over the golden path; each time there is one merge commit, one terminal per launch number, and nothing left over. The suite finishes in under five minutes.
- **For that test,** the stub needs one more line form, `sf <arguments>`, which runs `<state>/bin/sf` and ignores its exit code.
- **Out of scope.** Killing hc itself. Real agents.

### WP-12: this repository's factory

- **Goal.** The factory builds this repository.
- **Do.** Write the section 3 example to `.factory/`, adjust it to the real scripts and remote, add `guidance` if the repository has an `AGENTS.md` by then, and write `DEMO.md` with the section 1 script and what was seen.
- **Check.** `P npx sf validate`
- **Accept.** The orchestrator runs the demo with the owner present, on one small real change, including the kill in step 5. The owner answers one permission prompt from the room, with the implementer set to `unlisted: ask` for that item. The demo report also says whether a live `report` reminder worked, which WP-05 did not run. `DEMO.md` lists every place where the owner had to act beyond the script.
- **Out of scope.** Fixing what the demo finds; each finding becomes a work item.

### WP-13: foreman

- **Goal.** Plain text in the room is understood.
- **Do.** ADR 0013's foreman, with tools `create_work`, `list_work`, `show_work`, `steer`, `pause`, `resume`, `retry`, `cancel`. Each calls `Engine.execute` with a command id derived from the tool call, so a repeat after a crash does nothing.
- **Check.** `P npm run typecheck -w @sf/engine && P npm test -w @sf/engine`
- **Accept.** Tests use pi-ai's `faux` provider. A foreman command of an owner-only type is refused with `not_allowed`. Without a credential the room answers with help. A turn limit is set.
- **Out of scope.** Memory across rooms, web access.
- **Spike here.** R8.

### WP-14: benchmarks

- **Goal.** `sf bench <suite>` compares configurations.
- **Do.** ADR 0017. Replace the placeholder commit with a real one, and write three to five tasks from real failures found by then.
- **Check.** `P npm test -w @sf/daemon -- test/bench`
- **Accept.** With the stub agent: two configurations give two rows; a trial starts at the pinned commit; hidden checks are not in the brief; no trial merges; a second run writes a new result directory.
- **Out of scope.** Scorers, statistics, cost.

## 6. Risks to spike first

**Done.** The first four spikes have reported, and their results are in the ADRs.

| Spike | Question | State | What waits for it |
|---|---|---|---|
| S1 | pi-durable on Node 24: crash, resume, signals, chat entries | done, 15 of 15 tests | WP-04 can use it |
| S2 | driving hc from Node: outliving the starter, resubscribing | done, 13 of 13 tests | WP-02 can use it |
| S3 | launching Claude Code: settings, MCP, skills, session id, folder trust, status events | done, 7 sessions and 2 tests | WP-05 can use it |
| S4 | wt JSON, hooks, merge, remove | done, 24 of 24 tests | WP-03 can use it |

**Folder trust.** A git worktree inherits the trust of its main checkout, so `sf trust` once per checkout is enough. S3 tested this in a throwaway repository; WP-12 confirms it in this one. If a worktree does prompt, the owner sees it in the room like any other prompt.

**Remaining.** R2 is settled by WP-03: a conflict exits 2, prints no JSON, and leaves the rebase open. R4, R5, R6, and R9 are settled by WP-05 with three Haiku sessions: one allow rule covers the report command, `process.execve` keeps the terminal and the default login, a killed session resumes with its limits, and a finished session stays `done`.

| Id | Unverified fact | Cheapest test | In |
|---|---|---|---|
| R1 | the shape of hc's `status`, `turn`, `lost`, and `missed` events, which S2 did not see (`status` was seen once while planning: `data.status`, `data.status_ms`) | print OSC 7501 reports from a script, with the format taken from herdr-core's own docs; stop reading for a while. On any unknown event, resubscribe | WP-02 |
| R3 | `migrate` runs for a parked task whose definition has a higher version | park at version 1, reopen with version 2 | WP-04 |
| R7 | a daemon started by launchd can reach hc, sign commits, and read the Keychain | a one-shot LaunchAgent, run by the owner | WP-10 |
| R8 | pi-ai answers with the owner's API key | one short request, run by the owner | WP-13 |
| R11 | hc accepts the digit and letter names in `PROMPT_KEYS`, and Claude Code's permission prompt takes `1` | press `1` in one real prompt; if not, use `enter`, `down`, and `esc` only | WP-07, WP-12 |
| R10 | the login an account names is the one that answers, and trust is stored in `$CLAUDE_CONFIG_DIR/.claude.json` when an account sets that variable | the owner runs `/status` in `sf trust .`, once per account | WP-12 |
| R12 | `${NAME}` is replaced in a file given by `--mcp-config`. The documentation says so for `.mcp.json` | start one remote MCP server that needs a header; only when a factory first uses one | not in v0.1's demo |

## 7. Not in v0.1

- Remote machines: runners are `local` only; `surface` comes later through hc.
- Agents other than Claude Code: the adapter interface is ready, no second adapter exists.
- Automations, schedules, and webhooks: validated and reported as inactive.
- Scorers: validated and reported as inactive.
- Shared components: `imports/` and `extends` are errors.
- `hooks` and `networkPolicy`: errors, because they could not be enforced.
- Nested blueprint scopes and more than one gate per stage: errors.
- A model choosing between transitions: every edge names its outcomes.
- Pull requests and pushing: merges are local.
- More than one repository per factory.
- Structured permission prompts: the owner sees the screen and picks from `PROMPT_KEYS`.
- A sandbox around workers: permission rules are guard rails only.
- Cost and token reports.
- A desktop wrapper, notifications outside the browser, and phone layout.
- A remote control plane (ADR 0015).
- Clean-up of old item directories.
- Merging into a branch other than the repository's default (ADR 0023).

### Known limits

- **Keys can arrive after their prompt has gone.** hc presses keys after about 3 seconds of quiet, and `terminal.keys` has no condition like the `if` of `terminal.send`. If the owner answers a prompt in the attached terminal and in the page at nearly the same time, the page's keys can reach the next prompt. Closing this needs an `if` on `terminal.keys` in hc.
- **A lost connection during a start can start a program twice.** After `disconnected`, the daemon looks for the terminal once. If hc is still starting it, the daemon runs it again. While the first program runs, hc refuses the second because the name is taken, and the item blocks; `/resume` adopts the first. Only a program that has already ended by then runs twice.
