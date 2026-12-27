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
