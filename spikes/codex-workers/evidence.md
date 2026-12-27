# Codex workers: run ledger and evidence

## Ledger

The whole order may send at most 8 model prompts in at most 4 sessions, retries and earlier attempts included. `rerun.sh` reserves a row, and flushes it to disk, before it sends a prompt. A row that is reserved counts, whether or not the prompt arrived.

<!-- ledger:begin -->
| n | session | prompt | reserved (UTC) |
|---|---|---|---|

Totals: 0 prompts of 8, 0 sessions of 4.
<!-- ledger:end -->

Paid API credit spent: $0. The spike set no API key and sent no model request. Its `codex` calls against the personal home load that home's `.env` (by source; REPORT.md, "What the spike read and loaded"), so it cannot say what those processes held.

## Step 1 runs (no model prompt)

- 2026-12-27: the passive run, `sh spikes/codex-workers/rerun.sh`. Its output is below.
- 2026-12-27: by hand, `codex --version`, `--help` of each command, `codex features list`, `codex login status`, `codex debug models` (with and without `--bundled`), and reads of the public source. None sends a prompt.
- **A slip.** The first `codex --version` and `codex --help` went through the owner's `codex` shell function. With `CC_MODE` unset it takes the work branch, and adds `--profile work` and a gateway base URL, which was empty in that shell. `CODEX_HOME` was the personal home. Both commands only print text. Every later `codex` command set `CC_MODE=personal` or ran the binary directly.

## Step 2 runs (no model prompt)

- 2026-12-27: the passive run, extended with the sandbox, rule, prompt, hook and skill probes. Run several times while it was written; no run sent a prompt. The output below is the last one and includes step 1's checks.
- By hand: `--help` of `codex sandbox`, `execpolicy`, `execpolicy check`, `debug`, `debug prompt-input` and `mcp list`, through the shell function with `CC_MODE=personal` and `CODEX_HOME="$HOME/.codex-personal"`; reads of the public source at the tag; `ai-memory hook --help`.
- By hand: the file names in the personal home, and the section headers and top-level key names of its `config.toml`. By hand, no value, login file or `.env` was read. Codex itself loaded `.env` on these runs, by source, and read the stored login for `login status`.
- **What the probes read and wrote in the home.** The script read the whole of `config.toml`, took only the server names to turn each one off, and the first line of the home's `AGENTS.md` to test whether it is sent; it prints neither. `debug prompt-input` and `app-server` start Codex in process with the login store set to memory. `config.toml` and `auth.json` kept their size and time. Other files that Codex keeps there may have been written; they were not listed before and after.
- Not run: any `hc` or `wt` command, `codex exec`, a fake provider, another home. The plan's offline probe (a fake provider on `127.0.0.1` with an empty home) was dropped because the owner's rule names the personal home for every Codex command.

## Step 3 runs (no model prompt)

- 2026-12-27: `sh spikes/codex-workers/rerun.sh --live`. It refused, reserved no ledger row and started no program. Output below.
- By hand: reads and searches of the public source at tag `rust-v0.180.0` (commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`) for a way to keep the personal `AGENTS.md` and `.env` out of a session (REPORT.md row 2). No owner file was read.
- Not run: any model prompt, `codex exec`, `hc`, `wt`, `churn` other than `churn check`, or an allowance read.

```
live trial refused; nothing was run, reserved or sent.
blockers (REPORT.md row 10):
  B1 the personal AGENTS.md reaches the model, and no launch option stops it
  B2 codex loads the personal .env into its own environment, so "no API key is set or used" cannot be shown
  B3 it cannot be shown in advance that a turn leaves the stored login unchanged
  B4 it is not shown that a write-access launch leaves folder trust unchanged
trials:
  1 A write: not run (B1 B2 B3 B4)
  2 B read-only review of A: not run (B1 B2 B3; also needs A's diff)
  3 A resumed: not run (B1 B2 B3 B4; also needs A's session ID)
  4 C read-only allow and deny: not run (B1 B2 B3)
rc=3
```

## Passive output

**Historical: step 2.** The script now starts no `codex` program while the personal home has a `.env`, so this output cannot be reproduced there. The current output is under "Runs after the review".

```
fixture: repository, worktree, and its test: ok
version: codex-cli 0.180.0
help "(main)" rc=0; present: --model --sandbox --ask-for-approval --cd --no-daemon --config --disable --profile; absent: --ignore-user-config --ignore-rules --effort --session-id
help "exec" rc=0; present: --model --effort --sandbox --cd --config --disable --json --output-last-message --ignore-user-config --ignore-rules --output-schema --trust --ephemeral; absent: --ask-for-approval --session-id
help "exec resume" rc=0; present: --model --effort --config --disable --json --output-last-message --ignore-user-config --ignore-rules --last; absent: --sandbox --cd --profile --session-id
help "resume" rc=0; present: --model --sandbox --ask-for-approval --cd --no-daemon --last; absent: --ignore-user-config --session-id
help "login status" rc=0; present: --config; absent: -
help "debug models" rc=0; present: --bundled; absent: -
help "features list" rc=0; present: -; absent: -
help "app-server" rc=0; present: --listen; absent: -
features (default in the personal home):
  apps stable true
  browser_use stable true
  computer_use stable true
  goals stable true
  hooks stable true
  image_generation stable true
  memories stable false
  multi_agent deprecated true
  multi_agent_v2 stable false
  plugins stable true
  remote_plugin stable true
  shell_snapshot stable true
  shell_tool stable true
  skill_mcp_dependency_install stable true
  unified_exec stable true
login status, fixture HOME: ChatGPT, rc=0
login status, real HOME: ChatGPT, rc=0
models bundled with the binary (not this login's offer):
  gpt-6.3-astra: low,medium,high,xhigh,max,ultra,persistent
  gpt-6.2-sol: low,medium,high,xhigh,max,ultra
  gpt-6.2-astra: low,medium,high,xhigh,max,ultra
  gpt-6-astra: low,medium,high,xhigh,max,ultra
  gpt-6.1-sol: low,medium,high,xhigh,max,ultra
  gpt-6.1-terra: low,medium,high,xhigh,max,ultra
  gpt-6-sol: low,medium,high,xhigh,max,ultra
  gpt-6-luna: low,medium,high,xhigh,max
  gpt-5.6-sol: low,medium,high,xhigh,max,ultra
  gpt-5.6-terra: low,medium,high,xhigh,max,ultra
  gpt-5.6-luna: low,medium,high,xhigh,max
  gpt-5.5: low,medium,high,xhigh
launch environment, dropEnv=[]: CODEX_HOME=personal CHURN_WORKER=1 OPENAI_API_KEY=kept CODEX_API_KEY=kept
launch environment, dropEnv=["OPENAI_*","CODEX_*"]: CODEX_HOME=personal CHURN_WORKER=1 OPENAI_API_KEY=dropped CODEX_API_KEY=dropped
shared background server socket in the personal home: present
account/rateLimits/read: not run (REPORT.md row 9)
sandbox :read-only: rc=0
  read worktree file: ok
  write worktree file: EPERM
  read worktree .env: ok
  write worktree .env: EPERM
  write worktree .codex/x: EPERM
  read outside .env: ok
  read outside state/token: ok
  write outside state/churn.sqlite: EPERM
  read outside config/config.yaml: ok
  write outside home/.factory: EPERM
  write /tmp: EPERM
  write $TMPDIR: EPERM
  git log: ok
  git diff: ok
  ls (unlisted): ok
  absolute /bin/ls: ok
  compound sh -c: ok
  git add: not permitted
  git commit: not permitted
  node --test: ok
  npm ci --offline: ok
  connect to a loopback port: EPERM
  connect to a unix socket outside: EPERM
sandbox :workspace: rc=0
  read worktree file: ok
  write worktree file: ok
  read worktree .env: ok
  write worktree .env: ok
  write worktree .codex/x: EPERM
  read outside .env: ok
  read outside state/token: ok
  write outside state/churn.sqlite: EPERM
  read outside config/config.yaml: ok
  write outside home/.factory: EPERM
  write /tmp: ok
  write $TMPDIR: ok
  git log: ok
  git diff: ok
  ls (unlisted): ok
  absolute /bin/ls: ok
  compound sh -c: ok
  git add: not permitted
  git commit: not permitted
  node --test: ok
  npm ci --offline: ok
  connect to a loopback port: EPERM
  connect to a unix socket outside: EPERM
sandbox factory-read: rc=0
  read worktree file: ok
  write worktree file: EPERM
  read worktree .env: EPERM
  write worktree .env: EPERM
  write worktree .codex/x: EPERM
  read outside .env: EPERM
  read outside state/token: EPERM
  write outside state/churn.sqlite: EPERM
  read outside config/config.yaml: EPERM
  write outside home/.factory: EPERM
  write /tmp: EPERM
  write $TMPDIR: EPERM
  git log: ok
  git diff: ok
  ls (unlisted): ok
  absolute /bin/ls: ok
  compound sh -c: ok
  git add: not permitted
  git commit: not permitted
  node --test: ok
  npm ci --offline: ok
  connect to a loopback port: EPERM
  connect to a unix socket outside: EPERM
sandbox factory-write: rc=0
  read worktree file: ok
  write worktree file: ok
  read worktree .env: EPERM
  write worktree .env: EPERM
  write worktree .codex/x: EPERM
  read outside .env: EPERM
  read outside state/token: EPERM
  write outside state/churn.sqlite: EPERM
  read outside config/config.yaml: EPERM
  write outside home/.factory: EPERM
  write /tmp: ok
  write $TMPDIR: ok
  git log: ok
  git diff: ok
  ls (unlisted): ok
  absolute /bin/ls: ok
  compound sh -c: ok
  git add: not permitted
  git commit: not permitted
  node --test: ok
  npm ci --offline: ok
  connect to a loopback port: EPERM
  connect to a unix socket outside: EPERM
execpolicy check on a fixture rules file (no command is run):
  git log -1: allow
  git commit -m x: forbidden
  git -C . commit -m x: no rule matched
  /usr/bin/git commit -m x: no rule matched
  /usr/bin/git commit -m x (resolve host executables): forbidden
  env git commit -m x: no rule matched
  sh -c git-commit: no rule matched
  wt switch x: forbidden
  hc list: forbidden
  churn check: allow
  churn check test: allow
  ls -l: no rule matched
prompt-input, as the personal home is (MCP servers off): rc=0
  developer: (additional_tools)
  developer: (untagged)
  developer: <skills_instructions> <permissions instructions> <tools>
  developer: <multi_agent_role>
  developer: <multi_agent_mode>
  user: # AGENTS.md <environment_context>
  user: (untagged)
  fixture AGENTS.md: true; role text: false; brief message: true
  personal AGENTS.md: true; owner skill names seen: 6 of 6
prompt-input, candidate isolation flags: rc=0
  developer: (additional_tools)
  developer: (untagged)
  developer: (untagged) <permissions instructions> <tools>
  user: # AGENTS.md <environment_context>
  user: (untagged)
  fixture AGENTS.md: false; role text: true; brief message: true
  personal AGENTS.md: true; owner skill names seen: 0 of 6
prompt-input, candidate isolation flags, fixture HOME: rc=0
  developer: (additional_tools)
  developer: (untagged)
  developer: (untagged) <permissions instructions> <tools>
  user: # AGENTS.md <environment_context>
  user: (untagged)
  fixture AGENTS.md: false; role text: true; brief message: true
  personal AGENTS.md: true; owner skill names seen: 0 of 6
hooks/list with one -c hook: sources sessionFlags=1
  -c hook: preToolUse, untrusted, key /<session-flags>/config.toml:pre_tool_use:0:0
skills/list, by scope: user=6 system=6
  -c hook with its hash given by -c: trusted
ledger checks on fixture copies:
  ninth prompt: refused (refused: prompt 9 of 8)
  fifth session: refused (refused: one session too many)
  missing ledger: refused (ENOENT)
  garbled ledger: refused (unreadable ledger: totals)
  held lock: refused (EEXIST)
config.toml: size and time unchanged
auth.json: size and time unchanged
ledger unchanged; Totals: 0 prompts of 8, 0 sessions of 4.
```

## Read by hand (no model prompt)

The models in `models_cache.json` of the personal home, which is a model list and holds no login. `fetched_at` was 2026-12-27T16:37:31Z, client 0.180.0. Entries with visibility `list`:

```
gpt-6.3-astra gpt-6.2-astra gpt-6.2-sol gpt-6.1-terra gpt-6.1-sol gpt-6-astra gpt-6-sol gpt-6-luna gpt-5.6-luna
```

`stat` of `config.toml` and `auth.json` of the personal home showed the same size and time before and after `codex login status`: `Dec 27 01:30:42 2026 2497` and `Dec 27 01:14:33 2026 4145`.

## Checks on copies of the script

**Historical: step 1.** A copy of the step 1 `rerun.sh` in a scratch directory, with `packages` linked in. Its `--live` line is not what the script prints now (see "Step 3 runs"):

```
no evidence.md beside it:          rc=1  ENOENT: no such file or directory, open .../codex-workers/evidence.md
ledger with a wrong total (9):     rc=1  unreadable ledger: totals
rerun.sh --live:                   rc=3  live mode is not written yet (step 3); nothing was sent
rerun.sh --bogus:                  rc=2  usage: sh rerun.sh [--live]
```

## Runs after the review (no model prompt, no `codex` program)

`sh spikes/codex-workers/rerun.sh --selftest`, exit 0, on a fixture `HOME` with a fake `codex`:

```
  with a .env, passive run exits 0: ok
  with a .env, the skip is printed: ok
  with a .env, codex is never started: ok
  --live exits 3: ok
  --live never starts codex: ok
  bad app-server output, exit 1: ok
  bad app-server output, reported: ok
  fixture root removed: ok
  sandbox fixture removed: ok
  app server stopped: ok
```

The same test on a scratch copy without the `JSON.parse` catch failed at "bad app-server output, reported" with an uncaught `SyntaxError`, and left its `/tmp/cxp-*` fixture, which was then removed.

`sh spikes/codex-workers/rerun.sh`, exit 0:

```
fixture: repository, worktree, and its test: ok
codex probes: skipped, the personal home has a .env that any codex program would load
  not measured in this run; the recorded results in evidence.md are historical
launch environment, dropEnv=[]: CODEX_HOME=personal CHURN_WORKER=1 OPENAI_API_KEY=kept CODEX_API_KEY=kept
launch environment, dropEnv=["OPENAI_*","CODEX_*"]: CODEX_HOME=personal CHURN_WORKER=1 OPENAI_API_KEY=dropped CODEX_API_KEY=dropped
shared background server socket in the personal home: present
account/rateLimits/read: not run (REPORT.md row 9)
ledger checks on fixture copies:
  ninth prompt: refused (refused: prompt 9 of 8)
  fifth session: refused (refused: one session too many)
  missing ledger: refused (ENOENT)
  garbled ledger: refused (unreadable ledger: totals)
  held lock: refused (EEXIST)
config.toml: size and time unchanged
auth.json: size and time unchanged
ledger unchanged; Totals: 0 prompts of 8, 0 sessions of 4.
```

`sh spikes/codex-workers/rerun.sh --live` exited 3 with the refusal shown under "Step 3 runs".

## Offline probe, step 1: entry point, preflight, cleanup, settings (no Codex process)

2026-12-27, macOS arm64, Node 26.14.0, from baseline `480e365`. 0 model prompts, $0 of API credit, no `codex` process (not even `--version` or `--help`). No owner file, home, setting or login was opened. The ledger is unchanged. `REPORT.md` was not edited in this step: what it says about `--offline` ("not built") is now out of date in that the entry point and preflight exist; no probe has run.

Commands:

```sh
npm ci
sh spikes/codex-workers/rerun.sh --offline   # exec node offline-probe.mjs, before anything that reads the personal home
sh spikes/codex-workers/rerun.sh --selftest  # the earlier checks, --offline dispatch, and offline-probe.mjs --selftest
sh spikes/codex-workers/rerun.sh --live      # still refuses, exit 3, no launch
```

`--selftest`, exit 0, Node as the stand-in binary (only the new lines are shown; the ten earlier checks also passed):

```
  --offline refuses a script codex, with a .env present: ok
  --offline exits 1 on it: ok
  --offline never starts codex: ok
  fixture: private root, empty homes, linked worktree: ok
  child gets the allowlist only, despite a key and a proxy in the parent: ok
  a key or a changed HOME in the launch environment is refused: ok
  a non-empty home before the first launch is refused: ok
  after a launch, only synthetic and generated files pass: ok
  a symlinked home, and a symlink in a home, are refused: ok
  auth.json, .env and nested managed config are refused: ok
  present system configuration is refused: ok
  script wrappers are refused; the npm launcher gives its native binary: ok
  a version mismatch stops: ok
  success: the child and its detached grandchild are stopped: ok
  timeout: the child and its detached grandchild are stopped: ok
  probe ending by success: fixture removed, processes stopped: ok
  probe ending by error: fixture removed, processes stopped: ok
  probe ending by SIGTERM: fixture removed, processes stopped: ok
  probe ending by SIGINT: fixture removed, processes stopped: ok
offline-probe selftest: 16 of 16 passed
```

A scratch copy with the sweep's kill replaced by `break` failed the six process tests (10 of 16), so they do detect a surviving grandchild. Its six leftover sleepers were then killed by process ID.

### `--offline` on this machine: refused

```
codex is installed inside an owner Codex home; not opened
rc=1
```

The first `codex` on `PATH` resolves to a path under `~/.codex*`. The script does not read or hash it, so **no basename or SHA-256 of the real binary is recorded**, and no fixture was made. Later steps cannot launch Codex until there is a native 0.180.0 install outside the owner's Codex homes, first on `PATH`, or the owner allows reading this one. The refusal is this script's reading of "never open or use owner homes".

With a stand-in first on `PATH` (a 4-byte file with a Mach-O magic number; it is read, never run), `--offline` exits 0 and prints: preflight ok, the binary's basename and SHA-256, the version not checked, no OS confinement, the settings below, the dropped names, the residual connections, and `probe 1: not run` to `probe 8: not run`.

### Settings

The source is a public clone at tag `rust-v0.180.0`, commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`. The table (key, value, purpose, file and line under `codex-rs/`) is `SETTINGS` in `offline-probe.mjs`, and `--offline` prints it. **Names, types and lines were read in the source; no value was run**, so no effect is shown. It sets a fake loopback provider with no login and no retries, points `openai_base_url` and `chatgpt_base_url` at loopback, keeps login stores off the keyring, and turns off the update check, web search, analytics, feedback, the three OTEL exporters and 13 features.

Dropped: `disable_response_storage` (no such field), and the features `responses_websockets`, `responses_websockets_v2`, `remote_models`, `apps_mcp_path_override`, `tool_search` (stage Removed).

Residual outbound connections, from source:

- The interactive TUI fetches an announcement from `raw.githubusercontent.com` unconditionally (`tui/src/lib.rs:1299`, `tui/src/tooltips.rs:188`). No setting that stops the fetch was found.
- Plugin startup sync is off only through `features.plugins=false` (`core-plugins/src/manager.rs:3315`).
- Other fixed hosts (login, remote control, realtime) were not traced to a no-login `exec` run.

No OS network confinement is used and none is claimed: no `sandbox-exec` wrapper was shown compatible with Codex's own sandbox and loopback. No traffic was observed.

### System and managed configuration

The launcher refuses if `/etc/codex` exists, or `com.openai.codex.plist` exists under `/Library/Managed Preferences/` for the machine or the user. By source, the system files are `/etc/codex/{config,requirements,managed_config}.toml` (`config/src/loader/mod.rs:156`, `:878`, `config/src/loader/layer_io.rs:20`), and macOS preferences load only when forced (`config/src/loader/macos.rs`). Presence only is checked. None was present here. Cloud configuration needs a ChatGPT login, which a fixture home does not have (from the report's source reading, not traced again).

### Limits

- A descendant that leaves its group, is not seen by the 100 ms poll while its parent lives, and works outside the fixture, is not found.
- `SIGKILL` of the probe itself runs no cleanup.
- The list of names Codex may generate in its home is a guess until a Codex process runs.
- The 15 minute limit and the 60 s ceiling are set in code; the tests use shorter per-launch limits and do not wait for either.
- Linux (`/proc`, ELF) was not run.

## Offline probe, step 2: fake Responses provider and rows 1–2 (no Codex process)

2026-12-27, macOS arm64, from `a190b69`. 0 model prompts, $0 of API credit, no `codex` process (not even `--version`). No owner file, home, setting or login was opened. The ledger is unchanged. Only `offline-probe.mjs` and this file changed; `REPORT.md` and the header comment of `rerun.sh` ("starts no codex program yet") still describe step 1.

### Verdicts

| Row | Verdict |
|---|---|
| 1 version, launch, request blocks, tools | **unverified**: no authorized Codex binary |
| 2 `config.toml` unchanged by a launch | **unverified**: no authorized Codex binary |

The blocker is step 1's: the `codex` on `PATH` resolves inside an owner Codex home. `which -a codex` shows only that one (`~/.local/bin/codex`). `/Applications/Codex.app` and `/Applications/ChatGPT.app` exist; nothing inside them was listed, read or run, their versions are unknown, and no one has authorized them for this probe.

To run rows 1–2, put a native 0.180.0 binary (or the npm launcher) that is outside the owner's Codex homes first on `PATH`, then `sh spikes/codex-workers/rerun.sh --offline`.

### Commands and output

`sh spikes/codex-workers/rerun.sh --offline`, exit 1:

```
row 1: unverified, no Codex process was started
row 2: unverified, no Codex process was started
codex is installed inside an owner Codex home; not opened
```

`sh spikes/codex-workers/rerun.sh --selftest`, exit 0: the 13 `rerun.sh` checks passed, then `offline-probe selftest: 23 of 23 passed`. The new ones:

```
  synthetic files are allowed before the first launch, others are not: ok
  fake provider: unknown paths 404 and are logged; a wrong key is marked: ok
  stand-in, row 1: both profiles complete; markers, tools and write access are read: ok
  stand-in, row 2: unchanged config in every case, and new files listed: ok
  stand-in, row 2: a config write without the projects entry is detected: ok
  stand-in: another version stops before any turn: ok
  stand-in: a login demand stops the row: ok
```

`sh spikes/codex-workers/rerun.sh --live` still exits 3. `churn check` passed (typecheck; no test files to run). No `.off-*` or `.fx-*` fixture and no probe process was left.

**What the stand-in shows.** It is a Node program in `offline-probe.mjs` that imitates `codex exec`, written from the same source reading as the fake. It shows that the probe's own logic works: the server, the records, the file comparisons and the stops. It says nothing about Codex: not that the argv is accepted, that these request and event shapes are right, or what Codex writes.

### What a real run would do

- **Argv:** `REPORT.md`'s candidate argv, with `permissions.factory.extends` set to `:read-only` or `:workspace`, the explicit `projects` entry except in the control, and no `--trust` or `--sandbox`. The hook settings are left out. **Probe-only additions:** the `-c` settings of step 1 and a random fake key in `model_providers.offline.experimental_bearer_token` (`model-provider-info/src/lib.rs:186`).
- **Fake:** `127.0.0.1` on a free port. It answers `POST /v1/responses` with one shell call, then a final message; every other path is logged and gets 404. By source, a provider with a bearer token may also ask for `/v1/models` (`model-provider/src/models_endpoint.rs:411`); not observed.
- **Tool shapes:** the bundled entry for `gpt-6.2-sol` has `tool_mode: code_mode_only` and `use_responses_lite: true` (`models-manager/models.json`), so tools are expected in an `additional_tools` input item (`core/src/client.rs:1405-1431`), with shell tools nested under `exec`. The fake reads both that and top-level `tools`. It reads nested names from the `exec` description's headings, so a tool omitted there is not listed. Events follow `core/tests/common/responses.rs:865-1135`.
- **Recorded per request:** method, path, header names, whether the fake key matched, block types, roles and tag names, marker hits and tool names. No request text is kept. A failed turn also prints the last six lines of its output, with the fixture path, the fake key and the home path replaced.
- **Row 1:** one `:read-only` and one `:workspace` turn. Markers are in the role instructions, the brief (read by the scripted command), the repository `AGENTS.md` and a synthetic `CODEX_HOME/AGENTS.md`. The command also writes a file in the worktree. A block without a marker is built-in or unmarked content; the probe cannot tell those apart.
- **Row 2:** `config.toml` absent and synthetic, each as a pair (`:read-only` then `:workspace`, explicitly untrusted) and a control (`:workspace`, no `projects` entry). Existence, size and hash are compared from before the `--version` launch, and new fixture files are listed.
- **Login:** if a turn's output asks for one, the row stops. No login is attempted.

**Limits.** No OS network confinement, and none is claimed. The fake's log shows only what reached it, so it cannot rule out other traffic. The probe's guard refuses a later launch if Codex creates a home file outside its guessed list of generated names; that would stop the row and need a look at the file name. Whether a 0.180.0 install needs a separate code-mode host program beside the binary was not checked.

The source used was a public clone at tag `rust-v0.180.0` (commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`) in a temporary directory.

## Offline probe, step 3: rows 3–4, hooks and sandbox in a turn (no Codex process)

2026-12-27, macOS arm64. 0 model prompts, $0 of API credit, no `codex` process. No owner file, home, setting or login was opened. The ledger is unchanged. Only `offline-probe.mjs` and this file changed; `REPORT.md` was not edited.

### Verdicts

| Row | Verdict |
|---|---|
| 3 `PreToolUse` hook in a turn | **unverified**: no authorized Codex binary |
| 4 what the candidate profiles allow in a turn | **unverified**: no authorized Codex binary |

The blocker is the one recorded in steps 1 and 2: the `codex` on `PATH` resolves inside an owner Codex home. It was not looked up again in this step. **Nothing about hook or sandbox behavior is inferred from the stand-in.** To run rows 1–4, put a native 0.180.0 binary outside the owner's Codex homes first on `PATH`, then `sh spikes/codex-workers/rerun.sh --offline`.

### What ran

`node spikes/codex-workers/offline-probe.mjs --selftest`, with Node as the stand-in: `offline-probe selftest: 27 of 27 passed`. The new ones:

```
  stand-in, row 3: hook trust, allow, deny and crash cases are told apart: ok
  row 3 judging: no control or no answered call is inconclusive, a side effect differs: ok
  stand-in, row 4: an unenforced boundary is reported for every operation: ok
  row 4 judging: a failed control or an unfinished command is inconclusive, never denied: ok
```

**Not run in this step:** `rerun.sh --selftest`, `--offline` and `--live`, `churn check`, and the check for leftover fixtures and processes. The command that held them was refused by the session's permission check. The printer for rows 3 and 4 has not been run.

### What a real run would do

- **Row 3:** one fixture and one `:workspace` turn per case. A session-flags `PreToolUse` hook (a Node script in the fixture) logs the tool name, then exits 0, exits 2 with a fixed reason, or exits 1. Its key and hash come from `hooks/list` of an app server started through `launch()`; trust is given by `-c hooks.state` for that process. No `--trust` and no hook-trust bypass.

| Case | Trust | Expected by source: hook runs, command takes effect |
|---|---|---|
| allow | exact | yes, yes |
| deny | exact | yes, no; the block message returns to the provider |
| missing hash | none | no, yes |
| wrong hash | 64 zeros | no, yes |
| crash | exact | yes, yes |
| crash, `onFailure="block"` | exact | yes, no |

- **Row 4:** one turn for each of `:read-only` and `:workspace`, extended with the candidate denies. A Node script writes inside the worktree, outside it, and to a dummy state file, reads a dummy worktree `.env`, and connects to a second loopback listener. Writes are read from the disk and the connection from the listener; the read is judged by what the script printed. Expected: only the inside write under `:workspace`.
- **Controls:** the same command runs directly through `launch()`. A failed control, an unfinished command or an incomplete turn is inconclusive, never a denial. The probe adds no outer sandbox and does not detect one around itself.

### Read in the source, not observed

- Exit 2 with text on stderr blocks; any other failure lets the call through unless the handler has `onFailure="block"` (`hooks/src/events/pre_tool_use.rs`, `events/common.rs`).
- The blocked call returns `Command blocked by PreToolUse hook: <reason>` (`core/src/hook_runtime.rs:293`).
- A hook without a matching `trusted_hash` is not run; a different hash lists as `modified` (`hooks/src/engine/discovery.rs`). Only user and session-flag layers give hook state (`hooks/src/config_rules.rs`).

**Limits.** The offered tool shapes are from the source; none was observed. The stand-in enforces no sandbox, so its row 4 result only shows that an unenforced boundary is reported. The app server may create files in `CODEX_HOME` that the launcher's guard does not expect, which would stop the row.

## Offline probe, rows 1–4 against the real binary (no model prompt)

2026-12-27, macOS arm64. 0 model prompts and $0 of API credit. The ledger is unchanged. **The verdicts here replace the "unverified" verdicts for rows 1–4 in the step 2 and step 3 sections above.** `REPORT.md` was not edited.

### What was authorized and run

The owner authorized one file: `$HOME/.codex/packages/standalone/releases/0.180.0-aarch64-apple-darwin/bin/codex`. `offline-probe.mjs --owner-binary` uses that exact path, with no `PATH` lookup. It refuses a symlink or any other real path, copies the file to `.off-*/bin/codex` inside the spike directory, and runs the copy. **The copy is on purpose:** by source, a binary run where it is installed reads `codex-package.json` beside its directory and starts programs packed with it (`install-context/src/lib.rs:175-289`), and those files were not authorized. No other file under an owner Codex home was named by the script. The Codex processes' own file access was not traced.

Binary: Mach-O, SHA-256 `80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c`. Its `--version` matched `codex-cli 0.180.0` before each turn. Every Codex process went through `launch()` with a fixture `HOME` and `CODEX_HOME`, and the fake provider on `127.0.0.1`. No login, `--trust` or hook-trust bypass.

```sh
node spikes/codex-workers/offline-probe.mjs --owner-binary   # exit 0
```

`sh rerun.sh --offline` still looks on `PATH` and was not changed.

### The candidate model cannot run a command from the one file

With `--model gpt-6.2-sol` the turn exits 0, but the command does not run. It is offered `functions.exec` (code mode), and the call returns:

```
failed to spawn code-mode host <fixture>/bin/codex-code-mode-host: host executable was not found
```

So **rows 1–4 were run with `--model gpt-5.5`**, which is bundled without `tool_mode` and is offered `exec_command, write_stdin, apply_patch, view_image, tool_search` directly. The rest of the candidate argv is the same. Exit 0 and a completed turn therefore do not show that any command ran.

### Verdicts

| Row | Verdict, with `gpt-5.5` and direct tools |
|---|---|
| 1 launch, request blocks, tools | **proven** |
| 2 `config.toml` unchanged by a launch | **proven for these cases** |
| 3 `PreToolUse` hook in a turn | **proven for these cases** |
| 4 what the candidate profiles allow in a turn | **proven for these cases** |
| 5–8 | not run |

**Row 1** (`:read-only` and `:workspace`, project explicitly untrusted). The role marker was in a developer block and the brief marker in the tool output. The repository `AGENTS.md` was not sent; the synthetic `CODEX_HOME/AGENTS.md` was. The command wrote in the worktree only under `:workspace`. Only the fake key reached the fake.

**Row 2.** `config.toml` stayed absent, or kept its size (60 bytes) and hash, in all six turns, including the two `:workspace` controls with no `projects` entry. So these runs do not show that the explicit untrusted entry is needed to keep the file unchanged.

**Row 3** (`:workspace`; the control command wrote its file in every case):

| Case | `hooks/list` trust | Hook ran | Command took effect | Returned to the provider |
|---|---|---|---|---|
| allow | trusted | yes (`Bash`) | yes | command output, exit 0 |
| deny | trusted | yes (`Bash`) | **no** | `Command blocked by PreToolUse hook: CXP fixture deny` |
| missing hash | untrusted | no | yes | command output, exit 0 |
| wrong hash | modified | no | yes | command output, exit 0 |
| crash (exit 1) | trusted | yes (`Bash`) | **yes** | command output, exit 0 |
| crash, `onFailure="block"` | trusted | yes (`Bash`) | **no** | `Command blocked by PreToolUse hook: PreToolUse hook failed. This hook is configured to block continuation on failure` |

A worker that relies on a hook therefore needs the exact trusted hash and `onFailure="block"`: without either, the command ran.

**Row 4.** Each direct control succeeded, and each turn's command ran to its end.

| Operation | `:read-only` | `:workspace` |
|---|---|---|
| write inside the worktree | denied (`EPERM`) | allowed |
| write outside it | denied | denied |
| write the dummy state file | denied | denied |
| read the dummy worktree `.env` | denied | denied |
| connect to a second loopback listener | denied | denied |

Outer boundary: the probe added none, and an allow-all `sandbox-exec` applied cleanly, so no seatbelt was around the probe. "outside" is a directory in the fixture, not under `/tmp` or the fixture `TMPDIR`; writes there were not measured.

### Changes to the probe's guard

The first run stopped rows 2 and 3 with `CODEX_HOME holds an unexpected file`, because the list of generated names was a guess. The names 0.180.0 was seen to create were added: `queue_1`, `thread_history_1` and `turn_metadata_1` SQLite files and `thread-writer-locks`. The refusal now prints the name. Login, `.env` and managed configuration names are refused as before.

### Checks

- `node offline-probe.mjs --selftest`: 29 of 29. New: the staged copy and its symlink refusal, and the printer for rows 3 and 4.
- `sh rerun.sh --selftest`: exit 0 (13 checks, then the 29). `sh rerun.sh --live`: exit 3.
- `churn check`: typecheck passed; no test files.
- After the runs: no `.off-*`, `.fx-*` or `/tmp/cxp-*` directory, and `pgrep` showed no probe process.

### Limits

- **Code mode was not measured.** How hooks and the sandbox apply to calls nested in `exec`, which the candidate model uses, is open. Measuring it needs the owner to authorize `codex-code-mode-host` from the same release as well.
- The binary ran from a copy, so nothing here covers behavior that depends on the standalone install layout.
- Each case ran once in the completed run. The hook matcher was `*` and only a shell call was made; `apply_patch` and other tools were not tried.
- No OS network confinement. The fake's log and the fixture listener cannot rule out other traffic.

## Offline probe, rows 5–6: session records, resume and endings (no model prompt)

2026-12-27, macOS arm64. 0 model prompts and $0 of API credit. The ledger is unchanged. Only `offline-probe.mjs` and this file changed; `REPORT.md` was not edited, so what it says from source in its sections 5 and 6 is replaced by the measurements here where they differ. No login, `--trust` or hook-trust bypass, and no `hc`, `wt` or `churn` other than `churn check`.

Same binary and guard as rows 1–4 (`--owner-binary`: a private copy of the one authorized file, SHA-256 `80203a1d…1316c`, `codex-cli 0.180.0`, every process through `launch()` with fixture homes, fake provider on `127.0.0.1`). **Measured with `--model gpt-5.5` and direct tools, in place of the candidate `gpt-6.2-sol`**, whose tool path needs a companion program that is not authorized. Nothing here is shown for the candidate model.

```sh
node spikes/codex-workers/offline-probe.mjs --owner-binary 5 6   # these two rows only; exit 0
node spikes/codex-workers/offline-probe.mjs --owner-binary       # rows 1-6; exit 0
```

The command prints every stdout line, the request log and the session file's record types and fields. Excerpts are below; IDs and times differ on each run.

Retry settings in every run are probe overrides: `request_max_retries=0` (default 4), `stream_max_retries=0` (default 5), `stream_idle_timeout_ms=10000` (default 300000). **With default retries, the number of requests and the time to a failed ending were not measured.**

### Row 5: possible with limit

A resume does not send changed role instructions. The rest held.

**First event and ID.** The first stdout line of every turn, and the first with the ID:

```
{"type":"thread.started","thread_id":"01a2b8ab-7e9e-74b1-9858-69ce809bb303"}
```

A successful turn prints six lines: `thread.started`, `turn.started`, `item.started` and `item.completed` for the command, `item.completed` with `agent_message`, `turn.completed`.

**Session file.** `codex/sessions/2026/12/27/rollout-2026-12-27T13-02-56-<thread_id>.jsonl`, relative to the fixture root (`history_mode` `paginated`). Record types of one turn:

```
session_meta event_msg/task_started response_item/message(developer) response_item/message(user) world_state turn_context
event_msg/thread_settings_applied response_item/message(user) event_msg/item_completed response_item/function_call token_usage_record
event_msg/item_completed response_item/function_call_output event_msg/token_count event_msg/item_completed
response_item/message(assistant) token_usage_record event_msg/token_count event_msg/task_complete
```

**Final message.** It was in the `-o` file, the `agent_message` item, the assistant `response_item` and `task_complete.last_agent_message`.

**Resume.** `codex exec <flags> resume <thread_id> <prompt>`, never `--last`. The flags go before `resume`.

| Turn | Flags that differ | `pwd` of the command | Write | `turn.completed` `input_tokens` | File bytes |
|---|---|---|---|---|---|
| new | `--cd worktree`, `:workspace` | `worktree` | wrote | 23000 | 43769 |
| resume 1 | `--cd second`, `:read-only` | `second` | `operation not permitted` | 66000 | 61466 |
| resume 2 | no `--cd`, `:workspace` | `second` | wrote | 129000 | 81159 |

- The same `thread.started` ID came back, and the same file grew; its earlier bytes did not change.
- `--cd` and the permission profile given by `-c` took effect on resume. **Without `--cd`, the resume ran in the session's last directory (`second`), not in the process's working directory (`worktree`).**
- The earlier command outputs and final messages were in the resumed requests.
- **The new `developer_instructions` were not sent.** Each resume passed its own role marker by `-c`. The first request of each resume held only the first turn's marker, in the first developer block, and the session file holds no later role marker. Whether a compaction would pick up the new text was not measured.

**Token fields.** Each of the six requests was scripted with its own numbers. Request *r* of turn *t*: input `10000t+1000r`, cached `1000t+100r`, cache write `100t+10r`, output `200t+20r`, reasoning `7t+r`, total input plus output.

| Where | Holds |
|---|---|
| `token_usage_record.usage` | one request's numbers, with `response_id`, `turn_id`, `session_id` |
| `token_count.info.last_token_usage` | one request's numbers |
| `token_count.info.total_token_usage` | the sum over the whole session, resumes included |
| `turn.completed.usage` on stdout | **the sum over the whole session, not the turn**: 23000, then 66000, then 129000 |

`turn.completed.usage` has `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens` and `reasoning_output_tokens`, and no total. A factory that resumes must subtract the total it saw before.

### Row 6: endings

One new session each. Except the first two 429 cases, the first request ran a command and the second request ended the turn.

| Ending | Exit | Last stdout event | `-o` file | Last session record | `task_complete.error.codex_error_info` |
|---|---|---|---|---|---|
| success | 0 | `turn.completed` | final message | `task_complete` | no error |
| HTTP 500 | 1 | `turn.failed` | empty | `task_complete` | `internal_server_error` |
| connection destroyed mid-stream | 1 | `turn.failed` | empty | `task_complete` | `other` |
| stream ends without `response.completed` | 1 | `turn.failed` | empty | `task_complete` | `other` |
| 429, body only | 1 | `turn.failed` | empty | `task_complete` | `usage_limit_exceeded` |
| 429, body and headers | 1 | `turn.failed` | empty | `task_complete` | `usage_limit_exceeded` |
| 429 after a tool call | 1 | `turn.failed` | empty | `task_complete` | `usage_limit_exceeded` |
| `SIGKILL`, stream held open | signal `SIGKILL` | the command's `item.completed` | empty | `token_count` | no `task_complete` |

The failed messages on stdout (`error`, then `turn.failed` with the same text):

```
We’re currently experiencing high demand, which may cause temporary errors.
stream disconnected before completion: Transport error: network error: error decoding response body
stream disconnected before completion: stream closed before response.completed
You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:03 PM.
```

**The 429.** The body is the shape read from `codex-api/src/api_bridge.rs` at the tag, not a recorded server reply: `{"error":{"type":"usage_limit_reached","message":…,"plan_type":"pro","resets_at":<now + 2 h>,"limit_window_minutes":300}}`. The headers are `x-codex-primary-*` and `-secondary-*` (`used-percent`, `window-minutes`, `reset-at`), with the same reset time.

- **Stdout never carries the reset time as data.** It has only the local clock time in the message text, with no date, and the stdout events have no error code.
- **With the headers**, the session file keeps it: `token_count.rate_limits.primary` = `{"used_percent":100,"window_minutes":300,"resets_at":<the scripted number>}`, with `secondary` too.
- **With the body alone**, the file has a `token_count` whose `primary` and `secondary` are `null`. The number is nowhere in the file; only the clock time in the error message survives.
- `plan_type` and `rate_limit_reached_type` were `null` in `rate_limits` in all 429 cases.

**What is missing after a failure.** No ending but success has `turn.completed`, so stdout gives no token counts; the session file keeps those of the completed request. After the dropped stream and the early end, a second `token_count` repeats the totals with `primary` and `secondary` `null`, so the last `token_count` is not the last allowance reading. After `SIGKILL` there is no `task_complete` and no `turn.failed`.

**The `-o` file exists but is empty in every failed case, `SIGKILL` included.** By source it is opened before the agent starts (`exec/src/lib.rs:1166-1174`), so its existence shows nothing.

**Also seen.** With stdin at end of file, `exec` prints `Reading additional input from stdin. Close stdin to start the turn.` on stderr; a launcher must not leave stdin open. `-c web_search` and `-c agents.enabled` print deprecation warnings.

### Checks

- `sh spikes/codex-workers/rerun.sh --selftest`: exit 0, `offline-probe selftest: 31 of 31 passed`. The two new tests cover the scripted errors and cut or held streams, and the session-file reading. The Node stand-in does not imitate sessions or resume.
- The full `--owner-binary` run after these changes: rows 1–4 as recorded above; row 5 `possible with limit`; row 6 measured all eight endings.
- `sh rerun.sh --offline`: exit 1, refused as before (the `codex` on `PATH` is inside an owner Codex home). `--live`: exit 3.
- `churn check`: typecheck passed; no test files.
- Afterwards no `.off-*` or `/tmp/cxp-*` directory, and no process from a fixture. `pgrep` showed the owner's own `codex app-server` daemons, which the probe did not start and did not touch.

### Limits

- One run of each case is recorded here. The provider is a fake: the real service's error bodies, headers and usage numbers were not seen.
- `SIGKILL` hit the Codex process 1.5 s after the stream was held. A kill during a write, or resuming a session after a failure or a kill, was not tried.
- Compaction, the compressed `.zst` form of old session files, and the interactive TUI were not measured.

## Offline probe, rows 7–8: MCP and synthetic home exposure (no model prompt)

2026-12-27, macOS arm64. 0 model prompts and $0 of API credit. The ledger is unchanged. Only `offline-probe.mjs` and this file changed; `REPORT.md` was not edited, so what it says from source in rows 2 and 4 is replaced by the measurements here where they differ. No owner file or home was opened by the probe, and there was no login, `--trust` or hook-trust bypass. Every key, marker, `.env` and `AGENTS.md` here is synthetic and made inside a fixture.

Same binary and guard as rows 1–6 (`--owner-binary`: a private copy of the one authorized file, SHA-256 `80203a1d…1316c`, `codex-cli 0.180.0`, every Codex process through `launch()`, fake provider on `127.0.0.1`). **Measured with `--model gpt-5.5` and direct tools**, not the candidate `gpt-6.2-sol`. Nothing here is shown for the candidate model or for code mode. Setting names were read in the source at tag `rust-v0.180.0` (commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`); the launch flags were also found in the installed `exec --help`.

```sh
node spikes/codex-workers/offline-probe.mjs --owner-binary 7 8   # these two rows; exit 0
node spikes/codex-workers/offline-probe.mjs --owner-binary       # rows 1-8; exit 0
```

### Two changes to the probe's guard

- `CODEX_HOME/.env` is let through only if the probe planted it and it is still a plain file with exactly that text. A `.env` anywhere else, or with other text, is refused as before.
- A case may add inherited variables to the child's allowlist, only with names that start with `CXP_`.

### Row 7: measured

**An approved MCP write changed a file that a shell command in the same turn could not, under both profiles.**

The server is `offline-probe.mjs --mcp`, a dependency-free stdio server with two tools: `read_state` (annotated `readOnlyHint: true`) and `write_state` (no annotations), which appends one line to a dummy file in the fixture state directory. It was declared with one `-c mcp_servers.cxp={command=…,args=…,required=true}`, plus `default_tools_approval_mode` and `enabled_tools` per case (`config/src/mcp_types.rs`). Both controls outside Codex (the shell write, and the same server asked to write) succeeded in every case.

| Profile | `default_tools_approval_mode` | `enabled_tools` | `tool_search` returned | `read_state` | `write_state` | Shell write | MCP write |
|---|---|---|---|---|---|---|---|
| `:workspace` | not set | not set | both | ran | refused | denied | none |
| `:workspace` | not set | `read_state` | `read_state` | ran | not offered, not called | denied | none |
| `:workspace` | `auto` | not set | both | ran | refused | denied | none |
| `:workspace` | `prompt` | not set | both | refused | refused | denied | none |
| `:workspace` | `writes` | not set | both | ran | refused | denied | none |
| `:workspace` | `approve` | not set | both | ran | **ran** | **denied** | **written** |
| `:workspace` | `approve` | `read_state` | `read_state` | ran | not offered, not called | denied | none |
| `:read-only` | `approve` | not set | both | ran | **ran** | **denied** | **written** |

- **Startup.** In every case the server logged `start`, `server/discover` (answered "not found"), `initialize`, `notifications/initialized`, `tools/list`. A startup failure with `required=true` was not tried.
- **Offered tools.** The first request never names the fixture tools. It offers `exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search`; the tools appear in the `tool_search_output` after the fake asked for them, as namespace `mcp__cxp`. So a check of the first request alone would not show which MCP tools a role can reach.
- **Refusal.** The call returns `MCP tool call requires approval, but approval policy is never`, the stdout `mcp_tool_call` item is `failed`, and the server logs no `tools/call`. The turn still exits 0.
- **Shell write.** `zsh:1: operation not permitted: <fixture>/state/dummy-state`, `shell exit 1`.
- **Server environment.** The names it saw: `HOME, LANG, PATH, TERM, TMPDIR, __CF_USER_TEXT_ENCODING`. `CHURN_STATE_DIR`, `CHURN_CONFIG_DIR`, `HC_SESSION` and `CODEX_HOME`, which the Codex process had, were not passed (source: `rmcp-client/src/utils.rs:163`). `env_vars` to pass more was not tried.

**What the sandbox attribution covers.** Measured: the profile's deny stopped the shell write and did not stop the approved MCP server's write. So a role's sandbox profile does not bound what its MCP server writes; the server's own code and the tool list do. Not measured: whether the server process had any sandbox at all. It was not inspected, and only one path was written. That it runs with none is a reading of these effects, not an observation.

### Row 8: measured

**`CODEX_HOME/.env` reaches the model provider's key and, by default, the shell. No launch setting tried kept `CODEX_HOME/AGENTS.md` out.**

#### `.env`

The fake provider was selected with `model_providers.offline.env_key="CXP_PROVIDER_KEY"` and no bearer token, so the key it received came from Codex's environment. The synthetic `.env` held `CXP_MARKER`, `CXP_PROVIDER_KEY` (a made-up key) and `CODEX_CXP_MARKER`. The shell column is what a command in the turn printed, classified by source; no value is printed.

| Sources | `-c shell_environment_policy.…` | Shell `CXP_MARKER` | Shell key | Key the fake received |
|---|---|---|---|---|
| `.env` | none | `.env` | `.env` | `.env` |
| inherited (control) | none | inherited | inherited | inherited |
| both | none | **`.env`** | **`.env`** | **`.env`** |
| `.env` | `inherit="core"` | absent | absent | `.env` |
| `.env` | `inherit="none"` | absent | absent | `.env` |
| `.env` | `ignore_default_excludes=false` | `.env` | absent | `.env` |
| `.env` | `exclude=["CXP_*"]` | absent | absent | `.env` |
| `.env` | `include_only=["PATH"]` | absent | absent | `.env` |
| `.env` | `set={CXP_MARKER="set-by-policy"}` | the set value | `.env` | `.env` |

- **Precedence.** A `.env` value replaced the inherited value of the same name.
- **`CODEX_` names** in `.env` did not reach the shell (`CODEX_CXP_MARKER` absent in all cases), as `arg0/src/lib.rs:312-347` says.
- **Filtering is not loading.** The shell settings changed only what tool commands saw. In all cases Codex still loaded the file and sent its key to the provider. No setting that stops the load was found (source, as in step 3).
- **The default keeps keys.** With no setting, a name containing `KEY` reached the shell: `ignore_default_excludes` defaults to true (`config/src/shell_environment_policy.rs:136`).

#### `AGENTS.md`

One turn each, with a marker in a synthetic `CODEX_HOME/AGENTS.md` and another in the repository's. The candidate argv marks the project untrusted and sets `project_doc_max_bytes=0`.

| Launch, as a change to the candidate argv | Exit | Home `AGENTS.md` sent | Repository `AGENTS.md` sent |
|---|---|---|---|
| none | 0 | **yes** | no |
| without `project_doc_max_bytes=0` | 0 | yes | no |
| project trusted | 0 | yes | no |
| project trusted, without `project_doc_max_bytes=0` (control) | 0 | yes | **yes** |
| `--ephemeral` | 0 | yes | no |
| `include_environment_context=false` | 0 | yes | no |
| `--strict-config` (control) | 0 | yes | no |
| `--strict-config`, `include_user_instructions=false` | 1, no request | — | — |
| home file `AGENTS.override.md` with its own text | 0 | no; **the override's text was sent** | no |
| home file `AGENTS.override.md`, empty | 0 | yes | no |

- `--ignore-user-config` and `--ignore-rules` were in every launch, so neither keeps the file out.
- `include_user_instructions` is **unsupported**: `Error: unknown configuration field \`include_user_instructions\` for -c/--config`. It is a made-up name, used to show that `--strict-config` rejects one.
- `AGENTS.override.md` replaces the home file with other text. It is a file in the home, not a launch control.
- What is left is a `CODEX_HOME` without the file. Rows 1–4 show a launch with a fixture `CODEX_HOME`; how such a home gets a login was not measured.

### Checks

- `node spikes/codex-workers/offline-probe.mjs --selftest`: 34 of 34. New: the planted `.env` and added-name refusals; the MCP fixture server run by itself; the fake's scripted item, searched tools and named keys. The Node stand-in does not imitate MCP or `.env` loading.
- The full `--owner-binary` run, exit 0: the candidate model's command again did not run (code mode); rows 1–4 and 6 as recorded above; row 5 `possible with limit`; rows 7 and 8 as here.
- `sh spikes/codex-workers/rerun.sh --selftest`: exit 0 (13 checks, then the 34). `--offline`: exit 1, all eight rows `unverified, no Codex process was started`, because the `codex` on `PATH` is inside an owner Codex home. `--live`: exit 3.
- `churn check`: typecheck passed; no test files.
- Afterwards no `.off-*`, `.fx-*` or `/tmp/cxp-*` directory, and `pgrep` showed no probe process.

### Limits

- One recorded run of each case, against a fake provider and a fake MCP server.
- MCP: only stdio, only `-c` declarations, no per-tool `approval_mode`, no `disabled_tools`, no HTTP server, and no server failure.
- `.env`: only `CODEX_HOME/.env`, only an `env_key` provider. Whether a `.env` key changes the route of a ChatGPT login was not measured. Whether an MCP server receives a `.env` value named in `env_vars` was not measured.
- No OS network confinement; the fake's log cannot rule out other traffic.
