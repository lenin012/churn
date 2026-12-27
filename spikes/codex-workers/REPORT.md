# Codex workers

macOS, 2026-12-27. Codex CLI 0.180.0 with the personal ChatGPT login (`CODEX_HOME="$HOME/.codex-personal"`). **Draft: step 1 of 4.** No model prompt has been sent. Rows 2 to 5 and 10, the readiness verdict and the rollout plan are not written.

**Readiness verdict:** not yet given for planner, implementer, reviewer, tester-fixer or spiker.

## How to rerun

```sh
npm ci
sh spikes/codex-workers/rerun.sh   # passive: no model prompt, no hc or wt command
```

It needs `codex` on `PATH` and the personal home. It runs the `codex` binary itself, not the owner's shell function, so it does not run that function's `cc-allowed` directory check. `cc-allowed personal` passed in this worktree. Its output of this step, and the ledger, are in [`evidence.md`](evidence.md).

Source citations are to `codex-rs/` of the public repository at tag `rust-v0.180.0`, the installed version (commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`):

```sh
git clone --depth 1 --branch rust-v0.180.0 https://github.com/openai/codex.git
```

That the installed binary was built from that tag was not verified.

## 1. Version and launch

**Verdict: possible, with the limit that no launch was run.**

`codex --version` gave `codex-cli 0.180.0`.

**How a worker starts today.** `packages/cli/src/start.ts:392-440` asks hc to run `[<churn>, "attempt", <runDir>]`, with the worktree as `cwd`, an empty `env`, and `churn.*` labels. `packages/cli/src/attempt.ts:194-196` then spawns the adapter's argv with `launchEnvironment`. `packages/wt/src/index.ts` makes a worktree with `wt -C <repo> switch --create <branch> --base <base> --no-cd --no-hooks --format json -y`. A Codex adapter would change only the argv.

**Proposed argv,** read-only and write roles:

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

## 6. Session ID and resume

**Verdict: possible, with the limit that the ID is learned after the start.**

- No help of `codex`, `exec`, `exec resume` or `resume` lists `--session-id` or another flag that chooses the ID (passive output).
- `codex exec --json` reports it in the `thread.started` event, field `thread_id` (`exec/src/event_processor_with_jsonl_output.rs:600-601`).
- The session file is `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<id>.jsonl` (`rollout/src/recorder.rs:1864`). A listing of the personal home showed `sessions/2026/12/27/rollout-2026-12-27T01-28-39-<uuid>.jsonl`. So the transcript path is not known before the start, and `start.ts` needs both before it.
- Resume: `codex exec resume <id or name> <message>`, or `codex resume <id or name> <message>`. Both also take `--last`, which a factory must not use: it picks the newest session, which may be the owner's.
- **`exec resume` has no `--sandbox`, `--cd` or `--profile`.** It takes `--model`, `--effort` and `-c`. From the source, a resume sends a sandbox or approval policy only when the launch names one, and otherwise the session keeps its own (`exec/src/lib.rs:1957-2062`). A tester-fixer that resumes with other permissions must pass them as `-c`.

**Unverified:** that the event arrives first, that a resume appends to the same file, that `-c sandbox_mode=...` changes a resumed session's sandbox, and how to find the ID of an interactive session.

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

**Unverified:** that a write-access `exec` run leaves `config.toml` unchanged (step 2 tests it offline), and which writes an interactive worker makes when its checkout is already trusted. The owner's `config.toml` was not opened.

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

This is the Codex CLI's personal login. It says nothing about the allowance of pi's login, which [`usage-allowance`](../usage-allowance/REPORT.md) measured on another account.

**Unverified:** every value, field and message above on this login.

## Rows not yet run

2. Isolation from personal configuration, instructions, MCP servers, plugins and history. **Not yet run.**
3. Sandbox and approval coverage. **Not yet run.**
4. Role MCP servers, skills and tool lists. **Not yet run.**
5. Completion, report, transcript and `Direction` fields. **Not yet run.**
10. Live trial. **Not yet run.**
