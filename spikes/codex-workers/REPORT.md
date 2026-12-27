# Codex workers

macOS, 2026-12-27. Codex CLI 0.180.0 with the personal ChatGPT login (`CODEX_HOME="$HOME/.codex-personal"`). Ten evidence rows, then a rollout plan. **No model prompt was sent**, in any step: 0 prompts of 8, 0 sessions of 4, $0 of paid API credit. The spike set no API key and sent no model request. It cannot say what its `codex` processes held: each one against the personal home loads that home's `.env` (see "What the spike read and loaded").

**Readiness verdict: none of the five worker roles is ready.** No Codex turn has run, neither hand-driven nor through the factory (no `hc`, `wt` or `churn` launch), so every judgement about a real turn is inference from help text, passive probes and source. A Codex role does not load today (row 1), and the personal home leaks the owner's `AGENTS.md` and loads its `.env` (row 2), which blocks all five (row 10). Beyond that: **planner** and **reviewer** are the nearest, inferred, because they only read, and the sandbox refused worktree writes in the probe (row 3); they still need an adapter, a session ID and a transcript reader (rows 5 and 6), and their Claude memory hooks would be lost (row 4). **Implementer** is further: under the sandbox `churn check` cannot write its state (row 3, from a dummy-state probe and source, `churn check` itself not run), and the deny list needs a hook never seen to fire. **Tester-fixer** is further still: its work is running tests, so it depends on checks run outside the sandbox or on a sandbox that lets them run. The probed profiles refused loopback; that was their default, and a setting that opens the network exists, untried (row 3). **Spiker** is not eligible on this evidence: `unlisted: auto` has no seen equivalent under `codex exec`. It also needs a network choice (row 3). Allowance is unread and unenforced: a non-Claude worker is always admitted as open (row 9).

| Row | Question | Verdict | Basis |
|---|---|---|---|
| 1 | Version and launch | possible; no launch run | command, source |
| 2 | Isolation | **not possible in full** with the personal home | command, source |
| 3 | Sandbox and approvals | write boundary shown; network and `/tmp` settings not tried; factory rules need a hook, unverified | command, source |
| 4 | MCP servers, skills, tools | MCP possible; hooks, skills, lists limited | source |
| 5 | Completion and transcript | possible with factory changes | source only |
| 6 | Session ID and resume | possible; ID known only after start | help, source |
| 7 | Folder trust | possible with limits | source only |
| 8 | Login and account | status and environment shown; no turn | command |
| 9 | Allowance and rejection | nothing observed | source only |
| 10 | Live trial | **not run, refused** | command |

"Source only" rows are not tests. A "shown" sandbox or preview probe is not a turn.

## How to rerun

```sh
npm ci
sh spikes/codex-workers/rerun.sh             # passive: no model prompt, no hc or wt command
sh spikes/codex-workers/rerun.sh --live      # refused, exit 3: runs nothing (row 10)
sh spikes/codex-workers/rerun.sh --selftest  # both of the above against a fixture HOME and a fake codex
```

The passive run needs the personal home. **While that home has a `.env`, as it does now, it starts no `codex` program.** It then measures only the launch environment, the shared server's socket and the ledger checks. The version, help, login, model, sandbox, rule, prompt, hook and skill results in this report are **historical**: they were measured in steps 1 and 2, before the script had this check, and cannot be rerun under this order's rules. With no `.env` the script would run them again, with `codex` from `PATH`. It runs the binary itself, not the owner's shell function, so it does not run that function's `cc-allowed` directory check. `cc-allowed personal` passed in this worktree. The outputs, and the ledger, are in [`evidence.md`](evidence.md).

### What the spike read and loaded

- `config.toml` of the personal home **was read**. The passive script of steps 2 to 4 read the whole file on each run and took from it only the MCP server names, which it did not print. Its section headers and top-level key names were also read by hand (row 2).
- The first line of the home's `AGENTS.md` was read by the script, to test whether it is sent; it was not printed. The script listed the names in `~/.agents/skills`. By hand: the file names in the home, one session file's name, and the model list `models_cache.json`.
- The spike's script and hand reads never opened `auth.json` or `.env`.
- **Codex itself loaded them.** By the source, every `codex` program loads `$CODEX_HOME/.env` into its environment before it reads its arguments (`arg0/src/lib.rs:167-169`, `:312-347`). So the spike's `codex` calls against the personal home, by script and by hand, loaded that file wherever it was there, including `codex sandbox`, which starts `node`, `git` and `npm`. Whether those children received the names was not checked. The environment the script gave `codex` does not prevent this. `codex login status` reports the stored login, so Codex read `auth.json` for it.
- Whether `.env` holds a key or anything secret is unknown.

Source citations are to `codex-rs/` of the public repository at tag `rust-v0.180.0`, the installed version (commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`):

```sh
git clone --depth 1 --branch rust-v0.180.0 https://github.com/openai/codex.git
```

That the installed binary was built from that tag was not verified.

## 1. Version and launch

**Verdict: possible, with the limit that no launch was run.**

`codex --version` gave `codex-cli 0.180.0`.

**How a worker starts today.** `packages/cli/src/start.ts:392-440` asks hc to run `[<churn>, "attempt", <runDir>]`, with the worktree as `cwd`, an empty `env`, and `churn.*` labels. `packages/cli/src/attempt.ts:194-196` then spawns the adapter's argv with `launchEnvironment`. `packages/wt/src/index.ts` makes a worktree with `wt -C <repo> switch --create <branch> --base <base> --no-cd --no-hooks --format json -y`. The terminal request would not change for Codex: only the argv does. Much else in the factory must change (rows 5, 6 and 9). Today a Codex role does not even load: `packages/definition/src/roles.ts:8` lists only `claude-code` and `stub`, and another type is the error `harness type "codex" is not supported`.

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
- **The `.env` file matters for money and secrets.** `dropEnv` cannot remove what Codex loads itself, so a key in that file would reach a worker. Its names and values were not looked at. The passive probes of this spike loaded it too ("What the spike read and loaded").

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

These are results for these four profiles as configured. The loopback, socket and `/tmp` rows are their defaults, not limits of Codex ("Settings that change these defaults").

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

**Settings that change these defaults.** Read in the source at the tag. **None was run or probed**, and `rerun.sh` sets none of them, so their effect is unverified.

| Setting | Applies to | By the source | Source |
|---|---|---|---|
| `permissions.<name>.network.enabled=true` | a named profile, such as `factory` | the sandbox's network is on; with no managed proxy, all outbound and inbound | `config/src/permissions_toml.rs:117`, `:382-385`; `core/src/config/permissions.rs:559-571`; `sandboxing/src/seatbelt.rs:280-282` |
| the same, with the experimental feature `network_proxy` and `network.domains`, `network.allow_local_binding` | a named profile | outbound goes through Codex's proxy under domain rules; `allow_local_binding` permits local servers and loopback. No loopback-only setting without `enabled=true` was found | `permissions_toml.rs:399-402`; `core/src/config/permissions.rs:145-158`; `seatbelt.rs:261-279`; `features/src/lib.rs:1953-1956` |
| `permissions.<name>.filesystem` entries `":slash_tmp"` and `":tmpdir"` as `"read"` or `"deny"` | a named profile | replaces the write access inherited from `:workspace` (a source test does this for `:tmpdir`; not run here) | `core/src/config/permissions.rs:868-869`; `permission_profile_tests.rs`, `default_permissions_profile_can_extend_builtin_workspace` |
| `sandbox_workspace_write.network_access`, `.exclude_slash_tmp`, `.exclude_tmpdir_env_var` | `--sandbox workspace-write` or `sandbox_mode`, and the implicit built-in profile. **Not** a named profile, so not the candidate argv | the same three choices | `config/src/types.rs:1394-1405`; `config/src/permission_config.rs:82-102`; `core/src/config/mod.rs:4133-4165` |

Managed requirements can constrain these (`core/src/config/network_proxy_spec.rs`); that was not examined. **The cost of an open network:** a command the model runs could send out whatever the sandbox lets it read, including the worktree and, by the probe, files outside it that no profile entry denies.

**What the probed profiles leave open:**

- **Needs a way outside the sandbox.** `churn check` writes the run folder, the database, a Git index and the test line's lock (`packages/cli/src/check.ts`, `checks.ts`). The probed profiles refuse writes to the state folder, so by the source and the dummy-state probe `churn check` cannot work under them. `churn rm` was not tried.
- **A choice of setting.** `/tmp` and `$TMPDIR` are writable under `:workspace` and `factory-write`; the settings above can exclude them. The probe's denied folders were not under `/tmp`, so a denied state folder there was not tried.
- **A choice of setting.** The network is off under all four profiles: a test cannot connect to its own loopback server, and, by the same boundary, an `npm ci` that must fetch would fail (only `--offline` was probed). The settings above may lift this.
- **No equivalent seen.** The spiker's `unlisted: auto`: `exec` refuses every approval.
- **Profile entries.** Only `.env` at the worktree root was denied. The other names of ADR 0019 need their own entries.

**Unverified:** that a hook fires and blocks in a turn; that `exec` accepts `default_permissions` as the sandbox choice (the preview's config loader did); `wt`, `hc` and `churn` themselves (the worker may run none of the first two, and `churn` needs a running attempt, so dummy files and a socket stood in); a launch's `npm ci` with real dependencies; listening on a port; and every setting under "Settings that change these defaults".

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

**Unverified:** that a write-access `exec` run leaves `config.toml` unchanged (no `exec` run was made; an offline one is an option, under "Gates"), and which writes an interactive worker makes when its checkout is already trusted.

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
- The login is stored in a file in the home, `auth.json` (seen by `stat`; the spike's own code never opened it).

**Unverified:** which of an inherited key and the stored login Codex would use, and whether two sessions that share this home disturb each other.

## 9. Allowance and rejection

**Verdict: possible, with the limit that nothing was observed: no reading of the allowance was made, and no rejection.**

**The no-turn read was not run.** `codex app-server` has the request `account/rateLimits/read` (`app-server/src/request_processors/account_processor.rs:1216`). Before it asks, it may refresh the login and rewrite the login file (`:1252`; `login/src/auth/manager.rs:2853-2870`, `:3910`): when the access token ends within 5 minutes, or, with no end time in the token, when the last refresh is over 8 days old. A rejected request also starts a refresh (`:2348`). The end time is inside `auth.json`, which this spike must not open, and the file's recent time (2026-12-27 01:14) does not prove it. So a read that changes no login cannot be shown in advance.

**What it would return,** from the source: for each meter `usedPercent`, `windowDurationMins` and `resetsAt`, with the plan word and credit booleans and balance (`app-server-protocol/src/protocol/v2/account.rs`, from line 975).

**Rejection, not observed.** An HTTP 429 with error type `usage_limit_reached` becomes `UsageLimitReached`, with the plan, the reset time, the window in minutes and the meters (`codex-api/src/api_bridge.rs:245-285`). The turn is not retried (`core/src/session/turn.rs:2298-2307`). From the source, `codex exec` then emits `turn.failed` with only a message text and exits 1 (`exec/src/event_processor_with_jsonl_output.rs`, `TurnStatus::Failed`; `exec/src/lib.rs:1867`).

**A reading after a turn.** A session file records `token_count` events, which carry `rate_limits` (`protocol/src/protocol.rs:2761`, `rollout/src/policy.rs:150`). This may be the safer source for a factory: it needs no extra request. A future live trial (gate G5) can check it on the sessions it makes.

Step 3 read no allowance, before or after: it sent no prompt, and the no-turn read above is still not shown to be safe. So the headroom of this login is unknown, and there is no session file to read `rate_limits` from.

This is the Codex CLI's personal login. It says nothing about the allowance of pi's login, which [`usage-allowance`](../usage-allowance/REPORT.md) measured on another account.

**Unverified:** every value, field and message above on this login.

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

## Candidate argv for rows 6, 7 and a future live trial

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

**Trust limits.** No `--trust` and no `--sandbox`. By the source, `exec` sends no folder when it starts a session (`exec/src/lib.rs:1901-1924`), and the app server saves trust only for a named folder with no decision and write access (`thread_processor.rs:1665-1686`). The `projects` entry is a second guard: it gives a decision for this process, so the second condition fails too. **No command has shown that a write-access launch leaves `config.toml` unchanged.** It takes a turn, against a model or against a fake provider (under "Gates"); neither was run. So a future live trial (gate G4) should run a read-only session first, compare `config.toml`'s size and time around it, and stop on any change. Until then a write-access launch counts as **not verified safe**. The brief's rule would mark it unsafe to try live if these two source guards are not accepted.

`--dangerously-bypass-hook-trust` is not proposed: it would also run hooks the factory did not write.

# Rollout plan

Options and recommendations only. Nothing here is decided, and nothing here was built or tested.

## Gates before any Codex turn

| Gate | What must be true | Today |
|---|---|---|
| G1 | The owner chose how the personal `AGENTS.md` stays out (a factory-only `CODEX_HOME`), or accepted that workers get it | open (row 10, B1) |
| G2 | No `.env` that Codex loads can hold a key or anything a worker must not have | open (B2) |
| G3 | The owner accepted that a turn may refresh the stored login | open (B3) |
| G4 | A read-only session ran first and left `config.toml` unchanged, then a write one | open (B4) |
| G5 | The live trial is written and passes its four trials | open: `--live` only refuses; it holds no runner |

**Option before any live trial: an offline probe.** The spike's plan (step 2) had an `--offline` mode: `codex exec` against a fake Responses server on `127.0.0.1`, with an empty throwaway `CODEX_HOME`. It sends no model prompt and needs no login, and an empty home has no `.env` or `AGENTS.md`. It was **not built or run**: the owner's rule names the personal home for every Codex command, and the plan allowed for that stricter reading. With the owner's permission to use a throwaway home, it could test trust writes (in that home's `config.toml`), hook firing, resume, the session file's form and exit codes. That would inform G4, G5 and slices 6 and 7 before any turn is spent. It could not show allowance values, a real rejection, a model's behavior, a login refresh or what the personal home adds, so it does not by itself pass a gate.

This spike may not use another home, so G1 and G2 cannot be lifted inside it. The caps and the no-key rule of this order stay as they are. A passed live trial is still hand-driven: it proves nothing about the factory's integration, which the slices below must prove.

## Slices

Each is one work order. Checks: the implementer runs the typecheck; the named test files and the full suite run at merge. Tests use fixtures and fake programs, never a model.

| # | Slice | Files (under `packages/` unless said) | Needs | Test that must pass |
|---|---|---|---|---|
| 1 | ADRs for the harness, its permission boundary, and the login scrub | `docs/adr/` (new files, `README.md`) | G1, G2 decided | none; owner reads |
| 2 | Scrub inherited `OPENAI_*` and `CODEX_*` | `agents/src/launch.ts`, `agents/test/launch.test.ts` | 1 | an inherited key is gone from the agent's and the check's environment; the account's `CODEX_HOME` stays |
| 3 | Call the adapter for `Direction` (no behavior change) | `contracts/src/agent.ts`, `agents/src/{index,claude-code,stub}.ts`, `cli/src/{start,attempt,session,rejection}.ts` | none | existing attempt, session and rejection tests |
| 4 | Record harness, model, account and subscription per attempt | `cli/src/{db,start,attempt}.ts`, `cli/test/attempt-record.test.ts` (new) | none | migration; old rows read as unknown |
| 5 | Session ID and transcript path learned after the start | `contracts/src/agent.ts`, `cli/src/{start,attempt,session,db,reconcile}.ts`, stub and tests | 3, 4 | a fake agent announces its ID late; a killed wrapper still finds the transcript |
| 6 | Codex transcript reader | `agents/src/codex-direction.ts`, `agents/test/…` | 3, G5 | parses sanitized records of the trial's own sessions: final message, offset after resume, tokens less the earlier total, failed turn |
| 7 | `PreToolUse` hook that applies the role's rules | `agents/src/codex-hook.ts`, `agents/test/…` | 1, G5 (hook seen to fire) | denied commands including `git -C`, absolute paths, `env`, `sh -c`; a crash blocks; a program that reads commands is refused |
| 8 | Codex adapter, and `codex` accepted as a worker harness | `agents/src/{codex,index}.ts`, `definition/src/roles.ts`, `cli/src/start.ts`, tests | 2, 5, 6, 7 | the exact argv; refused on `side: work`; refused with a Claude hook source |
| 9 | Checks, deletion and setup outside the sandbox | `cli/src/{attempt,check,rm}.ts`, `agents/src/codex.ts`, tests | 8, a choice below | a sandboxed fake agent gets a proof without write access to the database |
| 10 | Codex allowance, rejection and meters | `contracts/src/allowance.ts`, `definition/src/user-config.ts`, `cli/src/{allowance,worker-allowance,rejection,wake}.ts` | 4, 6 | unknown is not open; only a structured limit error is uncharged |
| 11 | Switching | `definition/src/{roles,user-config}.ts`, `cli/src/{worker-allowance,start,wake,session,db}.ts` | 8, 10 | no resume across families; no flapping; running attempts untouched |
| 12 | Visibility | `cli/src/{roster,timing,dashboard-data,dashboard-line}.ts`, tests | 4, 10, 11 | both families shown; missing data reads as unavailable |

Order: 3 and 4 can start now and are useful without Codex. 8 enables planner and reviewer first; implementer and tester-fixer wait for 9.

### Adapter and harness

- **Run `codex exec --json`** (row 1) with the candidate argv. It gives up the interactive hc screen and steering.
- `isTrusted` returns `undefined` (row 7). Never pass `--trust` or `--dangerously-bypass-hook-trust`.
- Guidance and role text go in `developer_instructions` (row 2).
- Permission rules are in one harness's syntax (ADR 0019), so a Codex role needs its own list. No Codex `allow` rule: it would run outside the sandbox (row 3).
- The daemon's denials (`git commit`, `push`, `merge`, `wt`, `hc`, `.env`, state and config) go in both the sandbox profile and the hook. Deny every `.env` name of ADR 0019, not only the one at the root.
- **Work side.** `start.ts:178` and `launch.ts:152` gate only Claude Code, and [ADR 0071](../../docs/adr/0071-work-installations-use-the-model-gateway.md) leaves "other harnesses" unchanged. A Codex role on a work installation would reach a model without the gateway. Slice 8 must refuse it.

### Session ID and transcript path (slice 5)

- A (recommended): the wrapper reads `thread.started` from the `--json` output, then writes the ID and path to the database and `attempt.json` at once, so reconcile can read a lost attempt. It must pipe and echo stdout, where it inherits it today.
- B: after the exit, find the session file by its recorded folder. It can pick the owner's session in the same worktree, and a dead wrapper records nothing.
- Unknown: whether hc reports any status for `exec`. `attempt.ts` uses it to tell "not started" and "stopped working", so slice 5 must not depend on it.

### `Direction` calls (slice 3)

`attempt.ts:352`, `session.ts` and `rejection.ts` call the Claude reader directly, and `start.ts:182` picks from two adapters. Pick one adapter by `record.harness` in one place. `denied` and `refusedCalls` come from a fixed prefix that the hook writes; a sandbox refusal stays unavailable (row 5).

### Inherited variables (slice 2)

`launch.ts:42` removes only `ANTHROPIC_*` and `CLAUDE*`; row 8 shows that `OPENAI_API_KEY` and `CODEX_API_KEY` are kept. Option A: each account sets `dropEnv` (works today, one forgotten line costs money). Option B (recommended): the launcher always removes both prefixes from what it inherited, then applies the account's `env`. Decide separately whether a check's environment loses them too: a repository's tests may need one. Neither stops a key in the home's `.env` (G2).

### What the sandbox and tools cannot do (slice 9)

| Gap | Options |
|---|---|
| `churn check` and `churn rm` write state | (a) the wrapper or an MCP server of ours runs them outside the sandbox (recommended; that MCP servers run outside is **unverified**); (b) an `allow` rule, which needs a rules file in a Codex home and runs outside; (c) add the state folder as writable: rejected, a worker could write its own proofs |
| `npm ci` needs the network, off by default | (a) the wrapper runs the role's `setupCommands` before the agent (recommended); (b) `network.enabled=true`: open network for the whole session; (c) the same with `network_proxy` and only the registry's domain: narrower, experimental |
| Loopback in tests, refused by default | (a) `churn check` outside the sandbox, as above (recommended for the tester-fixer); (b) `network.enabled=true`: a worker could send data out; (c) `network_proxy` with `allow_local_binding`: experimental |
| `/tmp` and `$TMPDIR` writable by default | (a) `":slash_tmp"` and `":tmpdir"` as `"read"` in the profile: tools and tests that write temporary files may then fail (inference); (b) refuse a state or home folder under them |
| Web search, `write_stdin` | disabled by flag; refused by the hook |
| `unlisted: auto` | none seen: keep the spiker off Codex |

The settings in these options are in the source at the tag (row 3) and none was tried. A live or offline trial must show each before a slice relies on it. A check runs worker-written code with the owner's rights today, so (a) is no weaker than a Claude worker's `churn check`.

## Declaring who runs a role

The factory already sets a harness for each role (`worker.md`), and one account for the factory (`x-churn.account`, ADR 0022, which rejected an account for each role).

| | A: factory, per role | B: factory, account per role | C: installation account |
|---|---|---|---|
| Where | `.factory/workers/*/worker.md` | the same, plus accounts | user `config.yaml` |
| Approved by | this repository: `.factory/**` is protected, so **the owner's merge**. With a home: the owner commits there and runs `churn home approve` (ADR 0070) | the same | the owner's direct edit: no review, no history |
| Definition hash | changes (the harness is in the roles, `load.ts`) | changes | unchanged |
| Open orders | without a home, read at their next start; **with a home they keep their pin** | the same | reached at once |
| ADR 0022 | kept: one account can hold both `CLAUDE_CONFIG_DIR` and `CODEX_HOME` | superseded in part | kept, but the installation now picks models |

**Recommendation:** the factory declares, for each eligible role, its harness and an optional alternate (family, model, effort), so both are reviewed, hashed and pinned. The installation's `config.yaml` holds only whether and when to switch, like `allowance.claude` (ADR 0059). Keep one account. The attempt records the harness that actually ran, because the hash does not say which was chosen. A pinned home order without an alternate cannot switch; it waits.

## Switching

| Trigger | For | Against | Recommendation |
|---|---|---|---|
| Owner-directed | predictable, needs no reading | owner must act | **first** |
| Confirmed rejection (ADR 0060) | structured evidence | none seen for Codex; work was already lost | second |
| Hold (95 %) | before a failure | needs a fresh reading of both | second |
| Slow (80 %) | keeps the pace | flaps; spends the other subscription early | no |

- **Never on a missing or stale reading**, and never on a message's text or a bare 429.
- **Running attempts are not moved or stopped.** A switch changes only the next start.
- **Anti-flapping (recommended):** a task switches at most once on its own; an order's role stays on the new family until the order ends; new orders go back only after a fresh reading taken after the reset is below `slowPercent`, not merely below hold. If both are held, hold. The owner's choice wins over all of it. ADR 0060's "third ending blocks" counts across both families.
- **Owner-directed** is an owner command or a config edit. A worker cannot give it (`CHURN_WORKER`, ADR 0022), and outside words must not (ADR 0046).

**Handover.** No session crosses families: `session.ts:41` already starts cold when the harness differs, if it is given the role that will really run. The new attempt gets:

- the plan, pinned as the newest passed planner report in the database;
- the branch and its commits: `workSoFar` (`session.ts`) does this for a cold implementer of a standalone order or one-order feature. Slice orders and the tester-fixer do not get it; the tester-fixer's brief holds the diff;
- uncommitted changes, left in the worktree (ADR 0060; a dirty worktree is not rebased). `unfinishedSection` (`start.ts`) is added only after an allowance ending and says "Claude allowance". Generalize it to name the attempt and the cause for any switch, and still forbid stash, reset, rebase and commit.

**Eligibility.** Planner and reviewer first; implementer after slice 9; tester-fixer after a trial of its test runs, under the way slice 9 chooses to run them; spiker no, because `unlisted: auto` has no seen equivalent, whatever the network setting. Each role is eligible only if the factory declares an alternate.

**Cross-family review.** Option (recommended): prefer a reviewer of the family that did not write the change, read from the attempts' records; if it is held, review with the same family and record it. Option: require it, and wait. A requirement gives one independent read but lets one subscription stop every merge.

## Allowance

**Today** a non-Claude worker is admitted as `open` under key `none` (`worker-allowance.ts:55`), and only Claude attempts can be uncharged (`rejection.ts:20`). The roster and dashboard evaluate only Claude.

- **Reading:** prefer `rate_limits` from the factory's own session files (row 9): no extra request and no extra login refresh, but fresh only after a turn. The `account/rateLimits/read` request waits for G3.
- **Unknown:** open (today's behavior; no protection), **slow (recommended**, ADR 0059's rule: one worker, whose turn gives a reading), or hold (safest; nothing could ever produce the first reading).
- **Windows:** store the window's length and reset, not Claude's `session` and `weekly_all` names.
- **Rejection:** uncharged only for a structured `usage_limit_reached` in the last record with a reset, as ADR 0060 asks. It was never observed, so charge until a real one is seen.

**Foreman, curator, lead.** They run pi on `openai-codex/gpt-6.2-sol` (the lead on `gpt-6-luna`, [usage-allowance](../usage-allowance/REPORT.md)), and ADR 0059 does not defer them. If Codex workers spend the same subscription, they can stop the foreman and so the whole floor. That spike found pi's login differed from the **default** Codex home on 2026-12-26; it says nothing about the personal home.

- **Treat the meters as shared until shown otherwise.** The same email or plan word is not proof either way.
- To show it: (a) an owner-approved comparison of the two logins' account and user IDs in memory, as that spike did, which reads login files and was not done here; (b) compare reset times of pi's `x-codex-*` headers and a session's `rate_limits` taken close together. Different resets suggest two meters; equal ones keep "shared". Repeat after any sign-in change.
- The owner can declare a meter name per account and per pi sign-in; no declaration means shared.
- While shared: (a) hold Codex workers at a lower percentage, to leave room for the foreman (recommended, with the number the owner's); (b) no reserve, as ADR 0059 does for interactive use; (c) keep workers off Codex while pi uses it.

## Records and views

**Per attempt, durable** (slice 4): harness, model, effort, account name, meter name (no account ID or token), why this family was chosen, and the attempt it took over from. Today `attempts` has a session ID and token counts but no harness or model; `attempt.json` has the harness and account only.

- `churn timing`: split runs, minutes, tokens and cold or resumed by family. Codex's input includes cached tokens: subtract them (row 5). Cross-family starts are cold.
- Roster: `allowanceHold` already names a provider; add Codex, and show the family of each running and queued task.
- Dashboard: one allowance card for each meter, "unknown" shown as such, and the roles that share pi's meter. It stays read-only (ADR 0065).

## Not portable from Claude Code

| Claude Code | Codex |
|---|---|
| chosen session ID, known transcript path | learned after the start |
| permission rules, deny what is not listed | sandbox plus our hook |
| hook format `claude-code`, so the ai-memory wiring | a role with those hooks is a definition error; a Codex format is needed, or `hooks: []` and no capture. No `PostToolUseFailure` or `StopFailure` |
| `--append-system-prompt-file`, new instructions on resume | `developer_instructions`; a resume may keep the old ones |
| `--plugin-dir` skills | files named in the instructions |
| denials in the transcript | only our hook's prefix |
| account MCP servers ([ADR 0074](../../docs/adr/0074-account-mcp-servers-for-claude-code-workers.md)) | not carried over |
| `/usage` with no turn | no safe no-turn read shown |
| interactive terminal, hc status | `exec` output; hc status unknown |
| `opus`, `sonnet` | other models and effort words |

## ADRs

| New ADR | Replaces in part |
|---|---|
| Codex is a worker harness, run by `exec`, with its ID learned after the start | 0019 (the list of adapters), 0063 (a session is a Claude session) |
| The Codex boundary is a sandbox, its network setting and our hook | 0019 ("denies what is not listed") |
| The launcher removes `OPENAI_*` and `CODEX_*` | 0022 |
| Allowance and rejection by provider and meter | 0059 (Codex is not read; non-Claude), 0060 (Claude only) |
| Roles declare an alternate; the installation decides switching | 0022 only if accounts per role are chosen |
| A work installation refuses Codex until it has a gateway route | 0071 ("other harnesses are unchanged") |

Smaller additions: a Codex hook format (0029), the new attempt columns (0064). Accepted ADRs are superseded, not edited.

## Gateway checks for later (none run)

Before a work installation may run Codex:

- A per-launch provider setting sends every model request to the gateway, and a local fake server sees it.
- With the gateway down or the token wrong, nothing falls back to a ChatGPT login or another provider.
- The home holds no login, `.env` or `config.toml` that changes the route; managed or cloud configuration cannot.
- The token reaches only the model requests: not a tool's environment, a session file or the output.
- The gateway serves the API form and streaming that Codex uses, and the model names of the roles.
- Web search, telemetry, update checks, plugins and MCP reach no other host.
- How the gateway reports a limit, and that it is never read as a subscription's.

## Not verified

Everything that needs a turn: that the argv starts, the hook fires, the session file looks as the source says, resume works, and any allowance value. All but the last could be tried offline against a fake provider, with the owner's permission (under "Gates"). Also the `hc` and `wt` behavior with a Codex process, the network and `/tmp` settings of row 3, MCP servers outside the sandbox, and whether the installed binary was built from the cited tag. The plan's file lists come from reading this repository; no slice was tried.

## Step 4 checks

This records the script as it was at step 4, before the `.env` check.

The passive script was rerun in this step: exit 0, its output identical to the "Passive output" in [`evidence.md`](evidence.md), `config.toml` and `auth.json` unchanged by size and time, and the ledger unchanged at 0 prompts and 0 sessions. `--live` was not run.

## Checks after the review

No `codex` program was started and no prompt was sent. `--selftest` passed all ten checks, among them: with a `.env` in the fixture home the fake `codex` is never called, and on app-server output that is not JSON the fixtures are removed and the server is stopped. The passive run exited 0 with the `codex` probes skipped and the ledger unchanged, and `--live` exited 3. Output is in [`evidence.md`](evidence.md).

After the second review, the sandbox settings of row 3 were read in a throwaway clone of the public source at the tag. No `codex` program was run, `rerun.sh` and `evidence.md` did not change, and no prompt was sent.
