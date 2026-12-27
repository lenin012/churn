# Codex workers

macOS, 2026-12-27. Codex CLI 0.180.0 with the personal ChatGPT login (`CODEX_HOME="$HOME/.codex-personal"`). **Draft: step 3 of 4.** No model prompt has been sent: the live trial was refused (row 10). The readiness verdict and the rollout plan are not written.

**Readiness verdict:** not yet given for planner, implementer, reviewer, tester-fixer or spiker.

**Found so far that stands in the way** (details in rows 2 to 5):

- With the personal home, the owner's personal `AGENTS.md` reaches the model whatever flags were tried. Codex also loads that home's `.env` file into its own environment.
- With approval `never`, Codex **allows** a command that no rule names. The sandbox limits it, but it is not the factory's "deny what is not listed".
- Under the sandbox, `churn check` cannot write its state, and `git commit` is refused.
- The factory reads every transcript with the Claude reader, and needs the transcript path before the start.
- So **no live trial was run**, and nothing about a real Codex turn is proven.

## How to rerun

```sh
npm ci
sh spikes/codex-workers/rerun.sh          # passive: no model prompt, no hc or wt command
sh spikes/codex-workers/rerun.sh --live   # refused, exit 3: runs nothing (row 10)
```

It needs `codex` on `PATH` and the personal home. It runs the `codex` binary itself, not the owner's shell function, so it does not run that function's `cc-allowed` directory check. `cc-allowed personal` passed in this worktree. Its latest output, and the ledger, are in [`evidence.md`](evidence.md).

Source citations are to `codex-rs/` of the public repository at tag `rust-v0.180.0`, the installed version (commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`):

```sh
git clone --depth 1 --branch rust-v0.180.0 https://github.com/openai/codex.git
```

That the installed binary was built from that tag was not verified.

## 1. Version and launch

**Verdict: possible, with the limit that no launch was run.**

`codex --version` gave `codex-cli 0.180.0`.

**How a worker starts today.** `packages/cli/src/start.ts:392-440` asks hc to run `[<churn>, "attempt", <runDir>]`, with the worktree as `cwd`, an empty `env`, and `churn.*` labels. `packages/cli/src/attempt.ts:194-196` then spawns the adapter's argv with `launchEnvironment`. `packages/wt/src/index.ts` makes a worktree with `wt -C <repo> switch --create <branch> --base <base> --no-cd --no-hooks --format json -y`. A Codex adapter would change only the argv.

**Proposed argv** from step 1. Step 2 replaces it with the fuller one under "Candidate argv":

```sh
# interactive, in the hc terminal
codex --no-daemon --model gpt-6.2-sol --sandbox <read-only|workspace-write> --ask-for-approval never \
  --cd <worktree> -c model_reasoning_effort='"medium"' -c developer_instructions='<role text and guidance>' \
  'Read the brief at <brief> and do what it says.'

# non-interactive
codex exec --ignore-user-config --ignore-rules --model gpt-6.2-sol --effort medium \
  --sandbox <read-only|workspace-write> --cd <worktree> -c approval_policy='"never"' \
  -c developer_instructions='<role text and guidance>' --json -o <runDir>/last-message.txt \
  'Read the brief at <brief> and do what it says.'
```

Every dedicated flag above is in the installed help of its command (`evidence.md`, passive output). The `-c` keys are in `config/src/config_toml.rs` (`developer_instructions` at line 265). The main help calls `-c` "Deprecated. Override a legacy configuration key", and there is no dedicated flag for role instructions.

| | Interactive | `codex exec` |
|---|---|---|
| Skip the owner's `config.toml` | **no flag** | `--ignore-user-config` |
| Skip `.rules` files | no flag | `--ignore-rules` |
| Events and the session ID | none on stdout | JSON lines with `--json` |
| Final message in a file | no | `-o` |
| Approval requests | `--ask-for-approval never` | refused in any case (`exec/src/lib.rs:2763`) |
| Untrusted folder | a trust screen (row 7) | runs in a Git repository, with project config off (`exec/src/lib.rs:1156`, `:741`) |
| Steering a running worker | the terminal | not seen in the help |

**Recommendation:** `codex exec`, for its isolation flags and its events. It gives up the interactive screen in the hc terminal.

**The shared background server.** The personal home has one running: its socket `app-server-control/app-server-control.sock` exists, and `ps` showed `codex app-server --listen unix:// ... --managed-daemon` from that home. The interactive program attaches to it unless `--no-daemon`, `--profile` or a non-feature `-c` override is given (`tui/src/daemon_startup.rs:74-135`). A worker that attached would run in a server that does not have its environment, such as `CHURN_WORKER`. An interactive launch must pass `--no-daemon`.

**Unverified:**

- That any of these argv starts, that `developer_instructions` reaches the model, and that the message is acted on.
- The `hc` and `wt` versions and flags: the worker is refused `hc` and `wt` commands, so none was run, and the script does not run them through the drivers either. The hc facts above are from the source of this repository.
- Whether hc reports a Codex session's status or turns.

Step 3 launched nothing (row 10), so these stay unverified.

## 6. Session ID and resume

**Verdict: possible, with the limit that the ID is learned after the start.**

- No help of `codex`, `exec`, `exec resume` or `resume` lists `--session-id` or another flag that chooses the ID (passive output).
- `codex exec --json` reports it in the `thread.started` event, field `thread_id` (`exec/src/event_processor_with_jsonl_output.rs:600-601`).
- The session file is `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<id>.jsonl` (`rollout/src/recorder.rs:1864`). A listing of the personal home showed `sessions/2026/12/27/rollout-2026-12-27T01-28-39-<uuid>.jsonl`. So the transcript path is not known before the start, and `start.ts` needs both before it.
- Resume: `codex exec resume <id or name> <message>`, or `codex resume <id or name> <message>`. Both also take `--last`, which a factory must not use: it picks the newest session, which may be the owner's.
- **`exec resume` has no `--sandbox`, `--cd` or `--profile`.** It takes `--model`, `--effort` and `-c`. From the source, a resume sends a sandbox or approval policy only when the launch names one, and otherwise the session keeps its own (`exec/src/lib.rs:1957-2062`). A tester-fixer that resumes with other permissions must pass them as `-c`.

**Unverified:** that the event arrives first, that a resume appends to the same file, that `-c sandbox_mode=...` changes a resumed session's sandbox, and how to find the ID of an interactive session.

Step 3 made no session and learned no ID, so the resume trial was not run (row 10).

## 7. Folder trust

**Verdict: possible, with limits: `isTrusted` can read the owner's decision without writing, but not every source of trust.**

**Storage:** `$CODEX_HOME/config.toml`, `[projects."<path>"] trust_level = "trusted" | "untrusted"` (`core/src/config/mod.rs:2686-2770`). A linked worktree also matches the key of its main checkout (`config/src/loader/mod.rs:1235`).

**Writes, from the source:**

| What | Writes trust | Source |
|---|---|---|
| The interactive trust screen, on the choice to trust | yes | `tui/src/onboarding/onboarding_screen.rs:977` |
| The app server starting a thread with a named folder, no saved decision and write access | **yes, with no question** | `app-server/src/request_processors/thread_processor.rs:1676-1698` |
| `codex exec --trust` | yes | `exec/src/lib.rs:616-640` |
| `codex exec` without `--trust` | no: it sends no folder with the thread | `exec/src/lib.rs:1901-1924` |

A factory must not pass `--trust`: by the warning at `exec/src/lib.rs:741`, it also allows the project's MCP commands to run outside the sandbox.

**`isTrusted`:** a `codex exec` launch needs no trust, so the adapter can return `undefined`, which the contract defines as "unknown or not needed". An interactive adapter could parse the user's `config.toml` and return `true` or `false` for the main checkout's real path, and `undefined` with no entry or an unreadable file. Managed configuration can also decide trust, and that answer would miss it. The repository has no TOML parser today.

**Unverified:** that a write-access `exec` run leaves `config.toml` unchanged (step 2 could not show this without a turn), and which writes an interactive worker makes when its checkout is already trusted. The owner's `config.toml` was not opened.

## 8. Login and account

**Verdict: proven for the status and for the launch environment; a model turn under it is not yet run.**

- `codex login status` gave `Logged in using ChatGPT`, exit 0, with the real `HOME` and with a fixture `HOME`. So the login is found through `CODEX_HOME` alone. With an API key the command prints part of the key (`cli/src/login.rs:565-600`), so the script prints only a fixed word.
- `CODEX_HOME` selects the home (`utils/home-dir/src/lib.rs:13-40`); it holds the login, the configuration and the sessions.
- An account declares it in the user config, with an absolute path, because `env` values are not expanded (`packages/definition/src/user-config.ts`):

  ```yaml
  accounts:
    personal:
      env:
        CODEX_HOME: /absolute/path/.codex-personal
      dropEnv: ["OPENAI_*", "CODEX_*"]
  ```

- On such a fixture config, `launchEnvironment` gave `CODEX_HOME` = the personal home and `CHURN_WORKER=1`. **Without `dropEnv`, an inherited `OPENAI_API_KEY` and `CODEX_API_KEY` were kept;** with it, both were dropped. `packages/agents/src/launch.ts` removes only `ANTHROPIC_*` and `CLAUDE*` by itself. A kept key could move a worker from the subscription to paid API use.
- **The owner's `codex` shell function does not apply to a worker.** It picks the login and the profile by `CC_MODE` and checks the directory. A worker's argv runs the binary without it. The factory's `trees` in the user config are then the only directory rule.
- The login is stored in a file in the home, `auth.json` (seen by `stat`; never opened).

**Unverified:** which of an inherited key and the stored login Codex would use, and whether two sessions that share this home disturb each other.

## 9. Allowance and rejection

**Verdict: possible, with the limit that nothing was observed: no reading of the allowance was made, and no rejection.**

**The no-turn read was not run.** `codex app-server` has the request `account/rateLimits/read` (`app-server/src/request_processors/account_processor.rs:1216`). Before it asks, it may refresh the login and rewrite the login file (`:1252`; `login/src/auth/manager.rs:2853-2870`, `:3910`): when the access token ends within 5 minutes, or, with no end time in the token, when the last refresh is over 8 days old. A rejected request also starts a refresh (`:2348`). The end time is inside `auth.json`, which this spike must not open, and the file's recent time (2026-12-27 01:14) does not prove it. So a read that changes no login cannot be shown in advance.

**What it would return,** from the source: for each meter `usedPercent`, `windowDurationMins` and `resetsAt`, with the plan word and credit booleans and balance (`app-server-protocol/src/protocol/v2/account.rs`, from line 975).

**Rejection, not observed.** An HTTP 429 with error type `usage_limit_reached` becomes `UsageLimitReached`, with the plan, the reset time, the window in minutes and the meters (`codex-api/src/api_bridge.rs:245-285`). The turn is not retried (`core/src/session/turn.rs:2298-2307`). From the source, `codex exec` then emits `turn.failed` with only a message text and exits 1 (`exec/src/event_processor_with_jsonl_output.rs`, `TurnStatus::Failed`; `exec/src/lib.rs:1867`).

**A reading after a turn.** A session file records `token_count` events, which carry `rate_limits` (`protocol/src/protocol.rs:2761`, `rollout/src/policy.rs:150`). This may be the safer source for a factory: it needs no extra request. Step 3 can check it on the sessions it makes.

Step 3 read no allowance, before or after: it sent no prompt, and the no-turn read above is still not shown to be safe. So the headroom of this login is unknown, and there is no session file to read `rate_limits` from.

This is the Codex CLI's personal login. It says nothing about the allowance of pi's login, which [`usage-allowance`](../usage-allowance/REPORT.md) measured on another account.

**Unverified:** every value, field and message above on this login.

## 2. Isolation

**Verdict: not possible in full with the personal home. Everything else tried can be turned off per launch.**

`codex debug prompt-input` renders what the model would be sent, with no turn. The script runs it in a fixture worktree with an `AGENTS.md` marker, a role marker in `developer_instructions`, and a brief marker as the message. It prints only block names and yes or no.

```
prompt-input, as the personal home is (MCP servers off):
  fixture AGENTS.md: true; role text: false; brief message: true
  personal AGENTS.md: true; owner skill names seen: 6 of 6
prompt-input, candidate isolation flags:
  fixture AGENTS.md: false; role text: true; brief message: true
  personal AGENTS.md: true; owner skill names seen: 0 of 6
```

| What | Personal source | Turned off by | Shown by |
|---|---|---|---|
| `config.toml` (model, sandbox, approvals, 3 MCP servers, hook state, one trusted project) | `$CODEX_HOME` | `codex exec --ignore-user-config` | help; `config/src/loader/mod.rs:656` |
| `.rules` files | `$CODEX_HOME/rules` (none today) | `--ignore-rules` | help; `core/src/exec_policy.rs:732` |
| Global `AGENTS.md` | `$CODEX_HOME` | **nothing found** | prompt preview; `codex-home/src/instructions/mod.rs`, used by the app server that `exec` runs |
| `.env` | `$CODEX_HOME` (present, never opened) | **nothing found** | `arg0/src/lib.rs:312-347`: every name is set except `CODEX_*` |
| Skills in `~/.agents/skills` and bundled skills | `HOME`, `$CODEX_HOME` | `-c skills.include_instructions=false`, `-c skills.bundled.enabled=false` | prompt preview |
| Repository `AGENTS.md` | worktree | `-c project_doc_max_bytes=0` | prompt preview |
| Multi-agent instructions and tools | defaults | `--disable multi_agent`, `-c agents.enabled=false` | prompt preview |
| Apps, plugins, shell snapshot and other features | defaults | `--disable <feature>` | prompt preview runs with them off; their absence was not listed one by one |
| Web search (runs at the provider, so no sandbox limits it) | default on | `-c web_search='"disabled"'` | accepted by the config loader; effect not shown |
| Hooks | `$CODEX_HOME` | `--ignore-user-config` and `--disable plugins` | `hooks/list` listed only the hook given by `-c`, with the user config loaded and plugins off |
| Past sessions, history, memories | `$CODEX_HOME` | a new session starts empty; `--disable memories` | source only |

- **A skill that is not advertised is still there.** `skills/list` showed `user=6 system=6` with the features off. A worker can read the files.
- **The role instructions and the first message work** in the preview: `developer_instructions` is in a developer block and the message is the last user block. The repository guidance must go into `developer_instructions`, as ADR 0019 asks.
- **Step 3 looked again in the source for a way around the two leaks, and found none that can run a worker.**
  - `AGENTS.md`: the session loads the home's instructions whenever it has a provider (`core/src/agents_md_manager.rs:105-109`). The app server's `thread/start.isolatedDynamicTools` starts a session without them, but it is experimental, requires a fresh ephemeral thread (so no resume) with no environment, and offers only the client's own tools, not Codex's shell or patch tools (`app-server-protocol/src/protocol/v2/thread.rs:161-164`, `core/src/thread_manager.rs:636-690`, `app-server/src/request_processors/thread_processor.rs:1782-1787`). `codex exec` was not seen to reach it.
  - `.env`: `load_dotenv()` is called with no option or condition around it (`arg0/src/lib.rs:167-169`, `:318-326`). It runs before the program reads its arguments.
- **The two leaks have no per-launch switch.** A factory-only `CODEX_HOME` with its own login would have neither. That is the owner's decision, and it was not tried: this step may use only the personal home.
- **The `.env` file matters for money and secrets.** `dropEnv` cannot remove what Codex loads itself, so a key in that file would reach a worker. Its names and values were not looked at.

**Unverified:** what a real `exec` turn receives (the preview has no `--ignore-user-config`, so it loaded the config with the MCP servers turned off), managed or cloud configuration, and whether two sessions disturb each other.

## 3. Sandbox and approvals

**Verdict: the sandbox gives a real write boundary. It does not give the factory's permission rules; those need a `PreToolUse` hook, which was not seen to fire.**

`codex sandbox -P <profile>` runs a command under Codex's own Seatbelt policy, with no model. The profiles `factory-read` and `factory-write` extend `:read-only` and `:workspace`, and are given by `-c`: they deny a dummy state folder, config folder and home `.env`, and `.env` at the worktree root.

| Operation, from a linked worktree | `:read-only` | `:workspace` | `factory-read` | `factory-write` |
|---|---|---|---|---|
| Write in the worktree | refused | ok | refused | ok |
| Write `.codex/` in the worktree | refused | refused | refused | refused |
| Read `.env` in the worktree; outside | ok | ok | refused | refused |
| Read dummy state token, config | ok | ok | refused | refused |
| Write dummy state, project home | refused | refused | refused | refused |
| Write `/tmp`, `$TMPDIR` | refused | **ok** | refused | **ok** |
| `git log`, `git diff`, `ls`, `/bin/ls`, `sh -c "… && …"`, `node --test` | ok | ok | ok | ok |
| `git add`, `git commit` | refused | refused | refused | refused |
| `npm ci --offline`, a package with no dependencies | ok | ok | ok | ok |
| Connect to a loopback port, or a Unix socket outside | refused | refused | refused | refused |

A refusal here is the operating system's (`EPERM`, or `not permitted` from git). It is an effect on the process, not a denied call: the command starts and runs up to that point.

**Command rules.** `codex execpolicy check` on a fixture rules file:

```
git log -1: allow
git commit -m x: forbidden
git -C . commit -m x: no rule matched
/usr/bin/git commit -m x: no rule matched
/usr/bin/git commit -m x (resolve host executables): forbidden
env git commit -m x: no rule matched
wt switch x: forbidden
hc list: forbidden
churn check: allow
ls -l: no rule matched
```

From the source:

- With approval `never`, an unmatched command that is not flagged as dangerous is **allowed** (`core/src/exec_policy.rs:907-912`). There is no "deny what is not listed".
- When every part of a command matches an `allow` rule, it runs **outside the sandbox** (`core/src/exec_policy.rs:495-510`). So the factory's allow list must not become Codex allow rules.
- A plain `bash -lc "a && b"` is split and each part checked (`core/src/exec_policy.rs:970-1004`). The `check` command does not split.
- Rules are read only from the `rules/` folder of a config layer: the home, a trusted project, `/etc/codex`, or managed configuration (`policy_files`). **No flag gives a launch its own rules.**

**The hook that could enforce them.** A `PreToolUse` hook can be given by `-c`, and `hooks/list` showed it:

```
-c hook: preToolUse, untrusted, key /<session-flags>/config.toml:pre_tool_use:0:0
-c hook with its hash given by -c: trusted
```

An untrusted hook does not run. The launcher can give the trust by `-c hooks.state` for that process only (`hooks/src/config_rules.rs`), which changes no file. This is the launcher vouching for its own hook, and the owner should accept it as such. The hash comes from `hooks/list`, so an adapter must ask for it or compute it, and it may differ between Codex versions. Limits from the source:

- A hook that fails lets the call through, unless it says `onFailure="block"` (the probe's hook did).
- Input typed into a shell that is already running (`write_stdin`) has no hook (`core/src/tools/handlers/unified_exec/write_stdin.rs:150-156`). The hook must refuse to start a shell or other program that reads commands.
- The hook sees shell calls as `Bash`, patches as `apply_patch`, and MCP tools by name. Provider-side tools such as web search have no hook.
- Hooks run through a login shell, outside the model's sandbox (`hooks/src/engine/command_runner.rs`).

**What must be enforced outside Codex, or decided** (no way around these was tried):

- `churn check` writes the run folder, the database, a Git index and the test line's lock (`packages/cli/src/check.ts`, `checks.ts`). The sandbox refuses writes to the state folder, so by the source and the dummy-state probe `churn check` cannot work as it is. `churn rm` was not tried.
- `/tmp` and `$TMPDIR` are writable for write roles. A state folder there is exposed.
- The network is off, also for a test that connects to its own loopback server, and for an `npm ci` that must fetch. The spiker's `unlisted: auto` has no equivalent under `exec`, which refuses every approval.
- Only `.env` at the worktree root was denied by the profile. The other names of ADR 0019 need their own entries.

**Unverified:** that a hook fires and blocks in a turn; that `exec` accepts `default_permissions` as the sandbox choice (the preview's config loader did); `wt`, `hc` and `churn` themselves (the worker may run none of the first two, and `churn` needs a running attempt, so dummy files and a socket stood in); a launch's `npm ci` with real dependencies; and listening on a port.

The allow and deny trial of step 3 was not run (row 10): no action was attempted by a model, so none was refused and none ran. The probes above are the only evidence, and they run no model.

## 4. Role MCP servers, skills and tools

**Verdict: possible for MCP servers, with limits for hooks, skills and tool lists.**

- **MCP servers:** `-c mcp_servers.<name>.…` declares them, and `--ignore-user-config` leaves only those. Each takes `enabled_tools` and `disabled_tools` (`config/src/mcp_types.rs:299-303`), which can carry a role's `mcp__<server>__<tool>` list.
- **A listed tool can still be refused.** With approval `never`, a call that needs approval is denied (`core/src/mcp_tool_call.rs:2104-2111`), unless the server has `default_tools_approval_mode="approve"` (`codex-mcp/src/mcp/mod.rs:98-117`). The factory must set it for the servers whose tools it lists.
- **Built-in tools:** there is no allow or deny list like Claude Code's. Features turn some off; the sandbox and the hook do the rest. Reading is not a separate tool: it is a shell command.
- **Skills:** no `--plugin-dir`. The role's skill files would sit in the run folder and be named in `developer_instructions`. No role of this repository declares a skill today.
- **Factory memory hooks:** today the definition refuses them for any harness but Claude Code (`packages/definition/src/roles.ts:123-124`). Codex has the events `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`, `Stop`, `Interrupt`, `SessionEnd`, `SubagentStart` and `SubagentStop`, but not `PostToolUseFailure` or `StopFailure`. The commands say `--agent claude-code`; `ai-memory hook --help` shows a free `<AGENT>` value.

**Unverified:** that an MCP server given by `-c` starts, that the lists hold in a turn, that MCP servers run outside the sandbox, and what `ai-memory` records from a Codex hook.

## 5. Completion, report, transcript and `Direction`

**Verdict: possible, with changes to the factory. Everything here is from source; no session was made and no session file was opened.**

**End and exit.**

| How it ends | Exit of `codex exec` | In the session file |
|---|---|---|
| The turn completes | 0; `-o` gets the final message | `task_complete` with `last_agent_message` |
| The turn fails | 1; no `-o` text | `task_complete` with `error` |
| Interrupted | 1 | `turn_aborted` |
| Killed (`SIGKILL`) | the signal | neither |

Sources: `exec/src/lib.rs:1754-1868`, `event_processor_with_jsonl_output.rs:765-802`, `rollout/src/policy.rs`. The factory takes the outcome from the last message, not from the exit code (`packages/cli/src/attempt.ts:354-359`), so this fits.

**Where and when.** `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<id>.jsonl` (row 6). The path is known only after `thread.started`. A new `exec` session records in the "paginated" format (`exec/src/lib.rs:1921`), so a reader must use that form.

**What must change.** `start.ts:401-403` records the transcript path and offset before the launch. `attempt.ts`, `session.ts` and `rejection.ts` call the Claude reader `readDirection` directly, not the adapter's `direction`. `start.ts:182` lists only the Claude Code and stub adapters. The attempt's terminal gets `--json` output, so something must catch the session ID, or find the file afterwards by its recorded folder.

| `Direction` field | From a Codex session file |
|---|---|
| `lastMessage` | `task_complete.last_agent_message` |
| `todos` | the arguments of the last `update_plan` call: `plan[].step` and `status` (`pending`, `in_progress`, `completed`) |
| `recentTools` | function and custom tool calls: name, arguments, line time |
| `context` | last `token_count`: `last_token_usage` and `model_context_window` |
| `tokens` | `token_count.total_token_usage`: input less `cached_input_tokens`, cached, `cache_write_input_tokens`, output. It counts the whole session, so a resumed launch must subtract the total before its offset |
| `denied`, `refusedCalls` | **no field.** A rule or hook refusal is only text in the call's output; the factory's hook can use a fixed prefix. A sandbox refusal looks like any failed command: unavailable |
| `apiError` | the `error` of `task_complete`; a limit has its own error code |
| `apiError.rejection` | window and reset from `rate_limits` in `token_count` (row 9); never observed |

**Resume and offsets.** A resume opens the same file and appends, so a byte offset separates one launch's records. The source has a job that compresses session files older than 7 days to `.zst` (`rollout/src/compression.rs`); whether it runs here was not checked. The role instructions are put into the session's first context (`core/src/session/mod.rs:5875`): **source reading suggests a resumed session keeps the old ones**, until the context is rebuilt. Sandbox and approval settings can be given again by `-c` (row 6). The Claude adapter's `renderPrompt` has no seen equivalent.

**Unverified:** every record and field on a real session file, the order of `thread.started`, the file after a kill, resume and compaction, and changed instructions on resume.

Step 3 made no session (row 10), so nothing here was checked against a real one, and no report was read with `readReport`.

## Candidate argv for rows 6, 7 and step 3

A write role. A read-only role extends `":read-only"`. None of this has been sent to a model.

```sh
codex exec --ignore-user-config --ignore-rules --json -o <runDir>/last-message.txt \
  --model gpt-6.2-sol --effort medium --cd <worktree> \
  -c approval_policy='"never"' -c web_search='"disabled"' -c agents.enabled=false \
  --disable apps --disable plugins --disable remote_plugin --disable shell_snapshot \
  --disable multi_agent --disable image_generation --disable browser_use --disable computer_use \
  --disable goals --disable memories --disable skill_mcp_dependency_install \
  -c project_doc_max_bytes=0 -c skills.include_instructions=false -c skills.bundled.enabled=false \
  -c default_permissions='"factory"' -c permissions.factory.extends='":workspace"' \
  -c permissions.factory.filesystem='{"<state>"="deny","<config>"="deny",":workspace_roots"={".env"="deny"},"glob_scan_max_depth"=3}' \
  -c projects='{"<main checkout>"={trust_level="untrusted"}}' \
  -c developer_instructions='<role text and guidance>' \
  'Read the brief at <brief> and do what it says.'
# plus, for the rules: -c hooks.PreToolUse=[…onFailure="block"…] and -c hooks.state={…trusted_hash…}
```

**Trust limits.** No `--trust` and no `--sandbox`. By the source, `exec` sends no folder when it starts a session (`exec/src/lib.rs:1901-1924`), and the app server saves trust only for a named folder with no decision and write access (`thread_processor.rs:1665-1686`). The `projects` entry is a second guard: it gives a decision for this process, so the second condition fails too. **No command has shown that a write-access launch leaves `config.toml` unchanged, and none can without a turn.** So step 3 should run a read-only session first, compare `config.toml`'s size and time around it, and stop on any change. Until then a write-access launch counts as **not verified safe**. The brief's rule would mark it unsafe to try live if these two source guards are not accepted.

`--dangerously-bypass-hook-trust` is not proposed: it would also run hooks the factory did not write.

## 10. Live trial

**Verdict: not run, so nothing is proven. It was refused before any prompt, because its safety conditions cannot be established with the personal home.**

```
$ sh spikes/codex-workers/rerun.sh --live    # exit 3
live trial refused; nothing was run, reserved or sent.
```

| Blocker | What shows it | What would lift it (the owner's decision; not tried) |
|---|---|---|
| B1. The personal `AGENTS.md` reaches the model | `personal AGENTS.md: true` under the candidate flags (`evidence.md`); no launch option in the source (row 2) | A factory-only `CODEX_HOME` without the file, or accepting that workers get it |
| B2. Codex loads the home's `.env`, which the spike must not read. A key in it cannot be ruled out, and `dropEnv` cannot remove it | the file is present (step 2); `arg0/src/lib.rs:312-347` | A factory-only `CODEX_HOME` without the file, or the owner stating that it holds no key and nothing a worker must not have |
| B3. A turn may refresh the stored login and rewrite `auth.json` | row 9; the token's end time is inside the file, and its recent time does not prove it | Accepting that a worker refreshes the login as any use of Codex does |
| B4. A write-access launch is not shown to leave folder trust unchanged | two guards in the source, no command (candidate argv, "Trust limits") | Accepting the source guards, with a read-only session first and `config.toml`'s size and time compared |

B1 and B2 each forbid even a read-only prompt. No other Codex home was used.

| Trial | Result |
|---|---|
| 1. Session A writes a small change with a test and a naming rule | **not run** |
| 2. Session B reviews A's diff, read-only | **not run** |
| 3. A resumed by its learned ID, referring to the naming rule | **not run** |
| 4. Session C tries one allowed and one denied action, read-only | **not run**: nothing refused, nothing ran, nothing attempted |

**Totals:** 0 prompts of 8, 0 sessions of 4, $0 of paid API credit. No `hc` or `wt` command was run, and no fixture worktree was made for a live run.

**Session files.** The trial made none, so there is nothing to remove. A trial that runs would leave one `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<id>.jsonl` per session, at most 4, and whatever else Codex keeps in that home. The spike deletes no owner file.

**`--live` is only the refusal.** It holds no code that starts a session, so a lifted blocker does not make it run: the trial would have to be written. It would be a hand-driven trial, not the factory's integration.
