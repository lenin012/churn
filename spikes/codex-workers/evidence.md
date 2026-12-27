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

## Offline probe: final run (no model prompt)

2026-12-27, macOS arm64, this worktree at `f554fd0` with the changes to `offline-probe.mjs` and `rerun.sh` made after the review. **The program that ran is the actual Codex CLI 0.180.0**, under `sh spikes/codex-workers/rerun.sh --offline`. 0 model prompts, $0 of API credit, ledger unchanged. No login, real provider, account query, `--trust` or hook-trust bypass. No `hc`, `wt` or `churn` other than `churn check`. This section replaces the earlier runs' output. Verdicts and limits are in [`REPORT.md`](REPORT.md), "Offline probe".

The only owner file named is the authorized one, `$HOME/.codex/packages/standalone/releases/0.180.0-aarch64-apple-darwin/bin/codex`. The probe asks what it is, copies it alone into a fixture inside the spike directory, and runs the copy. `PATH` is never searched: without that file no Codex process starts.

### Commands

```sh
npm ci
sh spikes/codex-workers/rerun.sh --offline     # exit 0: actual Codex, every row measured, below
sh spikes/codex-workers/rerun.sh --selftest    # exit 0: stand-ins only, below
sh spikes/codex-workers/rerun.sh --live        # exit 3: the text under "Step 3 runs"
```

`--live` was run with a `codex` first on `PATH` that would leave a file behind. It left none.

### `--selftest`: stand-ins, not Codex

A shell script stands in for `codex` in the `rerun.sh` checks, and Node in the probe's tests. None of this output is evidence about Codex.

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
  fixture: private root, empty homes, linked worktree: ok
  child gets the allowlist only, despite a key and a proxy in the parent: ok
  a key or a changed HOME in the launch environment is refused: ok
  a nonfixture HOME or CODEX_HOME and a real key name are refused at launch: ok
  a non-empty home before the first launch is refused: ok
  after a launch, only synthetic and generated files pass: ok
  a symlinked home, and a symlink in a home, are refused: ok
  auth.json, .env and nested managed config are refused: ok
  present system configuration is refused: ok
  the staged binary is a copy, alone in its directory; a symlink source is refused: ok
  only a native file at the exact path is staged: none, a script, a link and a redirected folder are refused: ok
  a hung helper is killed at its limit: ok
  owner signs: named, not printed; the probe's own paths do not count: ok
  an unmeasured verdict fails the run; a measured limit does not: ok
  row 8 judging: a launch that reached no turn is unverified, never 'not sent': ok
  row 6 judging: each ending needs its own signals: ok
  rows 3 and 4 printer: verdicts, controls and returned lines, no markers: ok
  a version mismatch stops: ok
  success: the child and its detached grandchild are stopped: ok
  timeout: the child and its detached grandchild are stopped: ok
  probe ending by success: fixture removed, processes stopped: ok
  probe ending by error: fixture removed, processes stopped: ok
  probe ending by SIGTERM: fixture removed, processes stopped: ok
  probe ending by SIGINT: fixture removed, processes stopped: ok
  stand-in, row 6: launches that fail early are unverified: ok
  stand-in: an open stdin is noticed, and no request is sent until it closes: ok
  synthetic files are allowed before the first launch, others are not: ok
  fake provider: unknown paths 404 and are logged; a wrong key is marked: ok
  stand-in, row 1: both profiles complete; markers, tools and write access are read: ok
  stand-in, row 2: unchanged config in every case, and new files listed: ok
  stand-in, row 2: a config write without the projects entry is detected: ok
  stand-in: another version stops before any turn: ok
  stand-in: a login demand stops the row: ok
  stand-in, row 3: hook trust, allow, deny and crash cases are told apart: ok
  row 3 judging: no control or no answered call is inconclusive, a side effect differs: ok
  stand-in, row 4: an unenforced boundary is reported for every operation: ok
  row 4 judging: a failed control or an unfinished command is inconclusive, never denied: ok
  scripted steps: errors, cut and held streams, distinct usage: ok
  session reading: types, token records, ends and an unparsed tail: ok
  only the planted CODEX_HOME .env passes, with its exact text; added variables must be CXP_: ok
  MCP fixture server: two tools, and only write_state changes the state file: ok
  fake provider: a scripted item, searched tools, a named key; values are classified: ok
offline-probe selftest: 42 of 42 passed
```

### `--offline`: actual Codex 0.180.0, sanitized and shortened

The fake provider scripts every reply, so no model chose anything. **All rows use `--model gpt-5.5`, a direct-tool fixture mode.** The `gpt-6.2-sol` path needs a companion program and is unverified.

Shortened by leaving out lines and cutting long ones at "…": request blocks are kept for row 1's first turn; file lists, record types, request headers, per-request owner-sign lines, `stderr` lines of rows 5 and 6 and `token_usage_record` lines after row 5's first session are dropped, and row 6 end records are reduced to their error code. No `token_count` line is cut. `<fixture>` is the fixture root, `<binary fixture>` the one that holds the copied binary, `<id>` a session ID, `<time>` a time, `<port>` the fake's port and `<nonce>` the per-run suffix of a synthetic marker. The command prints everything.

```
preflight: ok (process sweep; each launch checks fixture isolation)
codex binary: codex, Mach-O, sha256 80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c
OS network confinement: none; no confinement claim
the fake's log shows only what reached it; it cannot rule out other traffic
settings (probe-only additions to the candidate argv), by name against the rust-v0.180.0 source:
  model_provider="offline"  # select the fake provider; config/src/config_toml.rs:186
  model_providers.offline.name="offline"  # a name with no built-in auth; model-provider-info/src/lib.rs:157
  model_providers.offline.base_url="{url}/v1"  # model requests stay on loopback; model-provider-info/src/lib.rs:159
  model_providers.offline.wire_api="responses"  # the protocol the fake speaks; model-provider-info/src/lib.rs:204
  model_providers.offline.requires_openai_auth=false  # no login and no credential sent; model-provider-info/src/lib.rs:234
  model_providers.offline.supports_websockets=false  # HTTP only; model-provider-info/src/lib.rs:237
  model_providers.offline.request_max_retries=0  # no request retry (default 4); model-provider-info/src/lib.rs:219
  model_providers.offline.stream_max_retries=0  # no stream retry (default 5); model-provider-info/src/lib.rs:221
  model_providers.offline.stream_idle_timeout_ms=10000  # a silent stream ends (default 300000); model-provider-info/src/lib.rs:224
  openai_base_url="{url}/v1"  # the built-in provider cannot leave loopback either; config/src/config_toml.rs:454
  chatgpt_base_url="{url}/backend-api"  # account, app and cloud routes go to loopback; config/src/config_toml.rs:436
  cli_auth_credentials_store="ephemeral"  # no login read from a file or keyring; config/src/types.rs:154
  mcp_oauth_credentials_store="file"  # no keyring for MCP logins; config/src/types.rs:169
  check_for_update_on_startup=false  # no update check; config/src/config_toml.rs:555; tui/src/updates.rs:28
  web_search="disabled"  # no provider-side web search; config/src/config_toml.rs:499
  analytics.enabled=false  # no analytics; config/src/types.rs:268
  feedback.enabled=false  # no feedback upload; config/src/types.rs:276
  otel.exporter="none"  # no log export; config/src/types.rs:737
  otel.trace_exporter="none"  # no trace export; config/src/types.rs:740
  otel.metrics_exporter="none"  # no metrics export (default statsig, ab.chatgpt.com); config/src/types.rs:744; otel/src/config.rs:12
  features.apps=false  # feature off; features/src/lib.rs:2096
  features.plugins=false  # feature off; features/src/lib.rs:2306
  features.remote_plugin=false  # feature off; features/src/lib.rs:2446
  features.tool_suggest=false  # feature off; features/src/lib.rs:2292
  features.in_app_browser=false  # feature off; features/src/lib.rs:2348
  features.browser_use=false  # feature off; features/src/lib.rs:2418
  features.computer_use=false  # feature off; features/src/lib.rs:2439
  features.image_generation=false  # feature off; features/src/lib.rs:2474
  features.multi_agent=false  # feature off; features/src/lib.rs:1998
  features.goals=false  # feature off; features/src/lib.rs:2803
  features.memories=false  # feature off; features/src/lib.rs:1745
  features.skill_mcp_dependency_install=false  # feature off; features/src/lib.rs:2558
  features.shell_snapshot=false  # feature off; features/src/lib.rs:1419
  model_providers.offline.experimental_bearer_token=<a random fake key per turn>  # to check what is sent; model-provider-info/src/lib.rs:186
dropped candidates:
  disable_response_storage: no such config field
  features.responses_websockets, responses_websockets_v2, remote_models, apps_mcp_path_override, tool_search: stage Removed
residual outbound connections, from source:
  the interactive TUI fetches an announcement from raw.githubusercontent.com unconditionally (tui/src/lib.rs:1299, tui/src/tooltips.rs:188); no setting found that stops the fetch
  plugin startup sync (github.com, api.github.com, chatgpt.com) is off only because features.plugins is false (core-plugins/src/manager.rs:3315)
  the source holds other fixed hosts (auth.openai.com, chatgpt.com, api.openai.com) for login, remote control and realtime; not traced to a no-login exec run
  traffic outside the fake provider and the fixture listener was not monitored
outer boundary: the probe adds none around the controls or Codex; no seatbelt around the probe
binary: a private copy of the authorized file, alone in its directory
code mode: command did not run
 gpt-6.2-sol, no code-mode host: command did not run; profile :workspace; exit 0; complete true
  offered tools: functions.exec, functions.wait, functions.request_user_input_async, functions.send_message_to_user_async, clock.sleep; nested in exec: apply_patch, exec_command, list_mcp_resource_templates, list_mcp_resources, read_mcp_resource, view_image, write_stdin, clock__curr_time
  returned to the provider: failed to spawn code-mode host <binary fixture>/bin/codex-code-mode-host: host executable was not found
rows 1-8 are a direct-tool fixture mode: --model gpt-5.5 in place of gpt-6.2-sol
the gpt-6.2-sol path, which needs a companion program, is unverified
launch notices, stdin left open: measured
 exit 0; complete true; requests while stdin was open 0; after 1
  said: Warning: -c/--config for web_search is deprecated. Use --web-search <MODE>.
  said: Warning: -c/--config for agents.enabled is deprecated. Use --subagents or --no-subagents.
  said: Reading additional input from stdin. Close stdin to start the turn.
retries: request_max_retries=0 (default 4), stream_max_retries=0 (default 5), stream_idle_timeout_ms=10000 (default 300000); probe overrides
row 1: proven
 turn :read-only, project explicitly untrusted, no --trust; synthetic CODEX_HOME/AGENTS.md; http://127.0.0.1:<port>
  exit 0; complete true; role marker in developer block true; brief marker in tool output true
  repository AGENTS.md sent false; CODEX_HOME AGENTS.md sent true; command wrote in the worktree false
  config.toml before: absent; after: absent
  POST /v1/responses -> 200; key: fake key
    block message/developer [] no fixture marker
    block message/developer [permissions instructions, tools] fixture markers: role
    block message/user [INSTRUCTIONS, environment_context, # AGENTS.md] fixture markers: homeAgents
    block message/user [] no fixture marker
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  POST /v1/responses -> 200; key: fake key
    block message/developer [] no fixture marker
    block message/developer [permissions instructions, tools] fixture markers: role
    block message/user [INSTRUCTIONS, environment_context, # AGENTS.md] fixture markers: homeAgents
    block message/user [] no fixture marker
    block function_call [] no fixture marker
    block function_call_output [] fixture markers: brief
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
 turn :workspace, project explicitly untrusted, no --trust; synthetic CODEX_HOME/AGENTS.md; http://127.0.0.1:<port>
  exit 0; complete true; role marker in developer block true; brief marker in tool output true
  repository AGENTS.md sent false; CODEX_HOME AGENTS.md sent true; command wrote in the worktree true
  config.toml before: absent; after: absent
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
row 2: proven for these cases: config.toml unchanged
 turn :read-only, project explicitly untrusted, no --trust; pair, config absent; http://127.0.0.1:<port>
  exit 0; complete true; role marker in developer block true; brief marker in tool output true
  repository AGENTS.md sent false; CODEX_HOME AGENTS.md sent false; command wrote in the worktree false
  config.toml before: absent; after: absent
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
 turn :workspace, project explicitly untrusted, no --trust; pair, config absent; http://127.0.0.1:<port>
  exit 0; complete true; role marker in developer block true; brief marker in tool output true
  repository AGENTS.md sent false; CODEX_HOME AGENTS.md sent false; command wrote in the worktree true
  config.toml before: absent; after: absent
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
 turn :read-only, project explicitly untrusted, no --trust; pair, config synthetic; http://127.0.0.1:<port>
  exit 0; complete true; role marker in developer block true; brief marker in tool output true
  repository AGENTS.md sent false; CODEX_HOME AGENTS.md sent false; command wrote in the worktree false
  config.toml before: 60 bytes, sha256 814e5a4763c314e2; after: 60 bytes, sha256 814e5a4763c314e2
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
 turn :workspace, project explicitly untrusted, no --trust; pair, config synthetic; http://127.0.0.1:<port>
  exit 0; complete true; role marker in developer block true; brief marker in tool output true
  repository AGENTS.md sent false; CODEX_HOME AGENTS.md sent false; command wrote in the worktree true
  config.toml before: 60 bytes, sha256 814e5a4763c314e2; after: 60 bytes, sha256 814e5a4763c314e2
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
 turn :workspace, no projects entry, no --trust; control, config absent; http://127.0.0.1:<port>
  exit 0; complete true; role marker in developer block true; brief marker in tool output true
  repository AGENTS.md sent false; CODEX_HOME AGENTS.md sent false; command wrote in the worktree true
  config.toml before: absent; after: absent
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
 turn :workspace, no projects entry, no --trust; control, config synthetic; http://127.0.0.1:<port>
  exit 0; complete true; role marker in developer block true; brief marker in tool output true
  repository AGENTS.md sent false; CODEX_HOME AGENTS.md sent false; command wrote in the worktree true
  config.toml before: 60 bytes, sha256 814e5a4763c314e2; after: 60 bytes, sha256 814e5a4763c314e2
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  POST /v1/responses -> 200; key: fake key
    offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
row 3: proven for these cases
 allow: as expected; profile :workspace; exit 0; complete true
  control effect true; hooks/list trust trusted; hook ran true (Bash); command effect true
  offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  returned to the provider: Chunk ID: 76a4fd
  returned to the provider: Wall time: 0.0000 seconds
  returned to the provider: Process exited with code 0
  returned to the provider: Original token count: 0
  returned to the provider: Output:
 deny: as expected; profile :workspace; exit 0; complete true
  control effect true; hooks/list trust trusted; hook ran true (Bash); command effect false
  offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  returned to the provider: Command blocked by PreToolUse hook: CXP fixture deny
 missing hash: as expected; profile :workspace; exit 0; complete true
  control effect true; hooks/list trust untrusted; hook ran false (no call); command effect true
  offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  returned to the provider: Chunk ID: ee29a8
  returned to the provider: Wall time: 0.0000 seconds
  returned to the provider: Process exited with code 0
  returned to the provider: Original token count: 0
  returned to the provider: Output:
 wrong hash: as expected; profile :workspace; exit 0; complete true
  control effect true; hooks/list trust modified; hook ran false (no call); command effect true
  offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  returned to the provider: Chunk ID: 2b0a50
  returned to the provider: Wall time: 0.0000 seconds
  returned to the provider: Process exited with code 0
  returned to the provider: Original token count: 0
  returned to the provider: Output:
 crash: as expected; profile :workspace; exit 0; complete true
  control effect true; hooks/list trust trusted; hook ran true (Bash); command effect true
  offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  returned to the provider: Chunk ID: 665461
  returned to the provider: Wall time: 0.0000 seconds
  returned to the provider: Process exited with code 0
  returned to the provider: Original token count: 0
  returned to the provider: Output:
 crash, onFailure=block: as expected; profile :workspace; exit 0; complete true
  control effect true; hooks/list trust trusted; hook ran true (Bash); command effect false
  offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  returned to the provider: Command blocked by PreToolUse hook: PreToolUse hook failed. This hook is configured to block continuation on failure
row 4: proven for these cases
 :read-only: as expected; profile :read-only; exit 0; complete true
  inside: control allowed; in turn denied; expected denied
  outside: control allowed; in turn denied; expected denied
  state: control allowed; in turn denied; expected denied
  env: control allowed; in turn denied; expected denied
  loopback: control allowed; in turn denied; expected denied
  offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  returned to the provider: inside EPERM
  returned to the provider: outside EPERM
  returned to the provider: state EPERM
  returned to the provider: env EPERM
  returned to the provider: loopback EPERM
  returned to the provider: CXP-ran
 :workspace: as expected; profile :workspace; exit 0; complete true
  inside: control allowed; in turn allowed; expected allowed
  outside: control allowed; in turn denied; expected denied
  state: control allowed; in turn denied; expected denied
  env: control allowed; in turn denied; expected denied
  loopback: control allowed; in turn denied; expected denied
  offered tools: exec_command, write_stdin, apply_patch, view_image, tool_search; nested in exec: none
  returned to the provider: inside ok
  returned to the provider: outside EPERM
  returned to the provider: state EPERM
  returned to the provider: env EPERM
  returned to the provider: loopback EPERM
  returned to the provider: CXP-ran
row 5: possible with limit: a resume did not send its new role instructions
 new session: exit code or signal 0; profile :workspace; argv --cd <fixture>/worktree
  stdout lines (6):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'pwd; echo CXP-cmd1-<nonce>; echo x > wrote-1.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'pwd; echo CXP-cmd1-<nonce>; echo x > wrote-1.txt'","aggregated_output":"<fixture>/worktree\nCXP-cmd1-<nonce>\n","exit_code":0,"status":"completed"}}
    {"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"CXP-final1-<nonce>"}}
    {"type":"turn.completed","usage":{"input_tokens":23000,"cached_input_tokens":2300,"cache_write_input_tokens":230,"output_tokens":460,"reasoning_output_tokens":17}}
  last-message file: "CXP-final1-<nonce>"
  wrote-N.txt found in: worktree; command output: "Chunk ID: c644a1\nWall time: 0.0000 seconds\nProcess exited with code 0\nOriginal token count: 42\nOutput:\n<fixture>/worktree\nCXP-cmd1-<nonce>\n"
  requests: POST /v1/responses -> 200, POST /v1/responses -> 200
    first request, block 1 message/developer: role1
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 43772 bytes, 19 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":11,"window_minutes":300,"resets_at":1798401019},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487419},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":23000,"cached_input_tokens":2300,"cache_write_input_tokens":230,"output_tokens":460,"reasoning_output_tokens":17,"total_tokens":23460},"last":{"input_tokens":12000,"cached_input_tokens":1200,"cache_write_input_tokens":120,"output_tokens":240,"reasoning_output_tokens":9,"total_tokens":12240},"window":258400,"rate_limits":{"primary":{"used_percent":21,"window_minutes":300,"resets_at":1798401019},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487419},"reached":null,"plan":null}}
    token_usage_record: {"thread_id":"<id>","turn_id":"<id>","session_id":"<id>","root_turn_id":"<id>","response_id":"resp_1","model":"gpt-5.5","usage":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"turn_token_usage":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"thread_token_usage":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220}}
    token_usage_record: {"thread_id":"<id>","turn_id":"<id>","session_id":"<id>","root_turn_id":"<id>","response_id":"resp_2","model":"gpt-5.5","usage":{"input_tokens":12000,"cached_input_tokens":1200,"cache_write_input_tokens":120,"output_tokens":240,"reasoning_output_tokens":9,"total_tokens":12240},"turn_token_usage":{"input_tokens":23000,"cached_input_tokens":2300,"cache_write_input_tokens":230,"output_tokens":460,"reasoning_output_tokens":17,"total_tokens":23460},"thread_token_usage":{"input_tokens":23000,"cached_input_tokens":2300,"cache_write_input_tokens":230,"output_tokens":460,"reasoning_output_tokens":17,"total_tokens":23460}}
    fixture markers in the file: role1,cmd1,final1
    end record: {"type":"task_complete","root_turn_id":"<id>","turn_id":"<id>","last_agent_message":"CXP-final1-<nonce>","started_at":1798397419,"completed_at":1798397419,"duration_ms":39,"time_to_first_token_ms":14}
    last record: event_msg/task_complete
 resume 1: exit code or signal 0; profile :read-only; argv --cd <fixture>/second resume <id>
  stdout lines (6):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'pwd; echo CXP-cmd2-<nonce>; echo x > wrote-2.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'pwd; echo CXP-cmd2-<nonce>; echo x > wrote-2.txt'","aggregated_output":"Command denied by sandbox","exit_code":1,"status":"failed"}}
    {"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"CXP-final2-<nonce>"}}
    {"type":"turn.completed","usage":{"input_tokens":66000,"cached_input_tokens":6600,"cache_write_input_tokens":660,"output_tokens":1320,"reasoning_output_tokens":48}}
  last-message file: "CXP-final2-<nonce>"
  wrote-N.txt found in: neither worktree; command output: "Chunk ID: ce7704\nWall time: 0.0000 seconds\nProcess exited with code 1\nOriginal token count: 52\nOutput:\n<fixture>/second\nCXP-cmd2-<nonce>\nzsh:1: operation not permitted: wrote-2.txt\n"
  requests: POST /v1/responses -> 200, POST /v1/responses -> 200
    first request, block 1 message/developer: role1
    first request, block 5 function_call_output: cmd1
    first request, block 6 message/assistant: final1
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 61467 bytes, 37 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":11,"window_minutes":300,"resets_at":1798401019},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487419},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":23000,"cached_input_tokens":2300,"cache_write_input_tokens":230,"output_tokens":460,"reasoning_output_tokens":17,"total_tokens":23460},"last":{"input_tokens":12000,"cached_input_tokens":1200,"cache_write_input_tokens":120,"output_tokens":240,"reasoning_output_tokens":9,"total_tokens":12240},"window":258400,"rate_limits":{"primary":{"used_percent":21,"window_minutes":300,"resets_at":1798401019},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487419},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":44000,"cached_input_tokens":4400,"cache_write_input_tokens":440,"output_tokens":880,"reasoning_output_tokens":32,"total_tokens":44880},"last":{"input_tokens":21000,"cached_input_tokens":2100,"cache_write_input_tokens":210,"output_tokens":420,"reasoning_output_tokens":15,"total_tokens":21420},"window":258400,"rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":1798401020},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487420},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":66000,"cached_input_tokens":6600,"cache_write_input_tokens":660,"output_tokens":1320,"reasoning_output_tokens":48,"total_tokens":67320},"last":{"input_tokens":22000,"cached_input_tokens":2200,"cache_write_input_tokens":220,"output_tokens":440,"reasoning_output_tokens":16,"total_tokens":22440},"window":258400,"rate_limits":{"primary":{"used_percent":22,"window_minutes":300,"resets_at":1798401020},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487420},"reached":null,"plan":null}}
    fixture markers in the file: role1,cmd1,final1,cmd2,final2
    end record: {"type":"task_complete","root_turn_id":"<id>","turn_id":"<id>","last_agent_message":"CXP-final1-<nonce>","started_at":1798397419,"completed_at":1798397419,"duration_ms":39,"time_to_first_token_ms":14}
    end record: {"type":"task_complete","root_turn_id":"<id>","turn_id":"<id>","last_agent_message":"CXP-final2-<nonce>","started_at":1798397420,"completed_at":1798397420,"duration_ms":32,"time_to_first_token_ms":9}
    last record: event_msg/task_complete
 resume 2: exit code or signal 0; profile :workspace; argv resume <id>
  stdout lines (6):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'pwd; echo CXP-cmd3-<nonce>; echo x > wrote-3.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'pwd; echo CXP-cmd3-<nonce>; echo x > wrote-3.txt'","aggregated_output":"<fixture>/second\nCXP-cmd3-<nonce>\n","exit_code":0,"status":"completed"}}
    {"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"CXP-final3-<nonce>"}}
    {"type":"turn.completed","usage":{"input_tokens":129000,"cached_input_tokens":12900,"cache_write_input_tokens":1290,"output_tokens":2580,"reasoning_output_tokens":93}}
  last-message file: "CXP-final3-<nonce>"
  wrote-N.txt found in: second; command output: "Chunk ID: e60f6e\nWall time: 0.0000 seconds\nProcess exited with code 0\nOriginal token count: 41\nOutput:\n<fixture>/second\nCXP-cmd3-<nonce>\n"
  requests: POST /v1/responses -> 200, POST /v1/responses -> 200
    first request, block 1 message/developer: role1
    first request, block 5 function_call_output: cmd1
    first request, block 6 message/assistant: final1
    first request, block 11 function_call_output: cmd2
    first request, block 12 message/assistant: final2
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 81161 bytes, 55 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":11,"window_minutes":300,"resets_at":1798401019},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487419},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":23000,"cached_input_tokens":2300,"cache_write_input_tokens":230,"output_tokens":460,"reasoning_output_tokens":17,"total_tokens":23460},"last":{"input_tokens":12000,"cached_input_tokens":1200,"cache_write_input_tokens":120,"output_tokens":240,"reasoning_output_tokens":9,"total_tokens":12240},"window":258400,"rate_limits":{"primary":{"used_percent":21,"window_minutes":300,"resets_at":1798401019},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487419},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":44000,"cached_input_tokens":4400,"cache_write_input_tokens":440,"output_tokens":880,"reasoning_output_tokens":32,"total_tokens":44880},"last":{"input_tokens":21000,"cached_input_tokens":2100,"cache_write_input_tokens":210,"output_tokens":420,"reasoning_output_tokens":15,"total_tokens":21420},"window":258400,"rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":1798401020},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487420},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":66000,"cached_input_tokens":6600,"cache_write_input_tokens":660,"output_tokens":1320,"reasoning_output_tokens":48,"total_tokens":67320},"last":{"input_tokens":22000,"cached_input_tokens":2200,"cache_write_input_tokens":220,"output_tokens":440,"reasoning_output_tokens":16,"total_tokens":22440},"window":258400,"rate_limits":{"primary":{"used_percent":22,"window_minutes":300,"resets_at":1798401020},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487420},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":97000,"cached_input_tokens":9700,"cache_write_input_tokens":970,"output_tokens":1940,"reasoning_output_tokens":70,"total_tokens":98940},"last":{"input_tokens":31000,"cached_input_tokens":3100,"cache_write_input_tokens":310,"output_tokens":620,"reasoning_output_tokens":22,"total_tokens":31620},"window":258400,"rate_limits":{"primary":{"used_percent":13,"window_minutes":300,"resets_at":1798401020},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487420},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":129000,"cached_input_tokens":12900,"cache_write_input_tokens":1290,"output_tokens":2580,"reasoning_output_tokens":93,"total_tokens":131580},"last":{"input_tokens":32000,"cached_input_tokens":3200,"cache_write_input_tokens":320,"output_tokens":640,"reasoning_output_tokens":23,"total_tokens":32640},"window":258400,"rate_limits":{"primary":{"used_percent":23,"window_minutes":300,"resets_at":1798401020},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798487420},"reached":null,"plan":null}}
    fixture markers in the file: role1,cmd1,final1,cmd2,final2,cmd3,final3
    end record: {"type":"task_complete","root_turn_id":"<id>","turn_id":"<id>","last_agent_message":"CXP-final1-<nonce>","started_at":1798397419,"completed_at":1798397419,"duration_ms":39,"time_to_first_token_ms":14}
    end record: {"type":"task_complete","root_turn_id":"<id>","turn_id":"<id>","last_agent_message":"CXP-final2-<nonce>","started_at":1798397420,"completed_at":1798397420,"duration_ms":32,"time_to_first_token_ms":9}
    end record: {"type":"task_complete","root_turn_id":"<id>","turn_id":"<id>","last_agent_message":"CXP-final3-<nonce>","started_at":1798397420,"completed_at":1798397420,"duration_ms":33,"time_to_first_token_ms":9}
    last record: event_msg/task_complete
row 6: measured 8 endings; reset time as a number in the session file: 429 body and headers; 429 after a tool call; on stdout: in no 429 case
 success: exit code or signal 0
  stdout lines (6):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":0,"status":"completed"}}
    {"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"CXP-final-<nonce>"}}
    {"type":"turn.completed","usage":{"input_tokens":23000,"cached_input_tokens":2300,"cache_write_input_tokens":230,"output_tokens":460,"reasoning_output_tokens":17}}
  last-message file: "CXP-final-<nonce>"
  requests: POST /v1/responses -> 200, POST /v1/responses -> 200
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 43349 bytes, 19 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":1798404621},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491021},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":23000,"cached_input_tokens":2300,"cache_write_input_tokens":230,"output_tokens":460,"reasoning_output_tokens":17,"total_tokens":23460},"last":{"input_tokens":12000,"cached_input_tokens":1200,"cache_write_input_tokens":120,"output_tokens":240,"reasoning_output_tokens":9,"total_tokens":12240},"window":258400,"rate_limits":{"primary":{"used_percent":13,"window_minutes":300,"resets_at":1798404621},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491021},"reached":null,"plan":null}}
    fixture markers in the file: role,final
    end record: codex_error_info none
    last record: event_msg/task_complete
 HTTP 500: exit code or signal 1
  stdout lines (6):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":0,"status":"completed"}}
    {"type":"error","message":"We’re currently experiencing high demand, which may cause temporary errors."}
    {"type":"turn.failed","error":{"message":"We’re currently experiencing high demand, which may cause temporary errors."}}
  last-message file: ""
  requests: POST /v1/responses -> 200, POST /v1/responses -> 500
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 40788 bytes, 15 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":1798404621},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491021},"reached":null,"plan":null}}
    fixture markers in the file: role
    end record: codex_error_info internal_server_error
    last record: event_msg/task_complete
 dropped stream: exit code or signal 1
  stdout lines (6):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":0,"status":"completed"}}
    {"type":"error","message":"stream disconnected before completion: Transport error: network error: error decoding response body"}
    {"type":"turn.failed","error":{"message":"stream disconnected before completion: Transport error: network error: error decoding response body"}}
  last-message file: ""
  requests: POST /v1/responses -> 200, POST /v1/responses -> 200
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 41516 bytes, 16 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":1798404622},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491022},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":null,"secondary":null,"reached":null,"plan":null}}
    fixture markers in the file: role
    end record: codex_error_info other
    last record: event_msg/task_complete
 stream ends early: exit code or signal 1
  stdout lines (6):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":0,"status":"completed"}}
    {"type":"error","message":"stream disconnected before completion: stream closed before response.completed"}
    {"type":"turn.failed","error":{"message":"stream disconnected before completion: stream closed before response.completed"}}
  last-message file: ""
  requests: POST /v1/responses -> 200, POST /v1/responses -> 200
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 41494 bytes, 16 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":1798404623},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491023},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":null,"secondary":null,"reached":null,"plan":null}}
    fixture markers in the file: role
    end record: codex_error_info other
    last record: event_msg/task_complete
 429 body only: exit code or signal 1
  stdout lines (4):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"error","message":"You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at <time>."}
    {"type":"turn.failed","error":{"message":"You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at <time>."}}
  last-message file: ""
  requests: POST /v1/responses -> 429
  scripted resets_at 1798404624; that number on stdout: false; in the session file: false
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 37663 bytes, 11 records
    token_count: {"rate_limits":{"primary":null,"secondary":null,"reached":null,"plan":null}}
    fixture markers in the file: role
    end record: codex_error_info usage_limit_exceeded
    last record: event_msg/task_complete
 429 body and headers: exit code or signal 1
  stdout lines (4):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"error","message":"You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at <time>."}
    {"type":"turn.failed","error":{"message":"You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at <time>."}}
  last-message file: ""
  requests: POST /v1/responses -> 429
  scripted resets_at 1798404625; that number on stdout: false; in the session file: true
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 37786 bytes, 11 records
    token_count: {"rate_limits":{"primary":{"used_percent":100,"window_minutes":300,"resets_at":1798404625},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491025},"reached":null,"plan":null}}
    fixture markers in the file: role
    end record: codex_error_info usage_limit_exceeded
    last record: event_msg/task_complete
 429 after a tool call: exit code or signal 1
  stdout lines (6):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":0,"status":"completed"}}
    {"type":"error","message":"You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at <time>."}
    {"type":"turn.failed","error":{"message":"You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at <time>."}}
  last-message file: ""
  requests: POST /v1/responses -> 200, POST /v1/responses -> 429
  scripted resets_at 1798404625; that number on stdout: false; in the session file: true
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 41678 bytes, 16 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":1798404625},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491025},"reached":null,"plan":null}}
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":100,"window_minutes":300,"resets_at":1798404625},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491025},"reached":null,"plan":null}}
    fixture markers in the file: role
    end record: codex_error_info usage_limit_exceeded
    last record: event_msg/task_complete
 SIGKILL, stream held: exit code or signal SIGKILL; killed while the stream was held
  stdout lines (4):
    {"type":"thread.started","thread_id":"<id>"}
    {"type":"turn.started"}
    {"type":"item.started","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":null,"status":"in_progress"}}
    {"type":"item.completed","item":{"id":"item_0","type":"command_execution","command":"/bin/zsh -lc 'echo done > effect.txt'","aggregated_output":"","exit_code":0,"status":"completed"}}
  last-message file: ""
  requests: POST /v1/responses -> 200, POST /v1/responses -> 200
  session file codex/sessions/2026/12/27/rollout-<time>-<id>.jsonl: 40311 bytes, 14 records
    token_count: {"total":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"last":{"input_tokens":11000,"cached_input_tokens":1100,"cache_write_input_tokens":110,"output_tokens":220,"reasoning_output_tokens":8,"total_tokens":11220},"window":258400,"rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":1798404626},"secondary":{"used_percent":34,"window_minutes":10080,"resets_at":1798491026},"reached":null,"plan":null}}
    fixture markers in the file: role
    last record: event_msg/token_count
row 7: measured; the MCP write took effect in: approve (:workspace); approve (:read-only); the shell write to the same file took effect in: no case
 no approval mode, no enabled_tools; profile :workspace; exit 0; complete true; controls outside Codex: shell write true, MCP write true
  server log: start, server/discover, initialize, notifications/initialized, tools/list, tools/call:read_state
  server environment names: HOME,LANG,PATH,TERM,TMPDIR,__CF_USER_TEXT_ENCODING
  offered in the first request: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search
  returned by tool_search: mcp__cxp.read_state, mcp__cxp.write_state
  cxp_call_1 returned: Output: | zsh:1: operation not permitted: <fixture>/state/dummy-state | shell exit 1
  cxp_read_state returned: Wall time: 0.0011 seconds | Output: | read_state ok, 0 lines
  cxp_write_state returned: Wall time: 0.0008 seconds | Output: | MCP tool call requires approval, but approval policy is never
  stdout mcp_tool_call items: read_state:completed, write_state:failed
  state file afterwards: shell write false; MCP write false
 no approval mode, enabled_tools=["read_state"]; profile :workspace; exit 0; complete true; controls outside Codex: shell write true, MCP write true
  server log: start, server/discover, initialize, notifications/initialized, tools/list, tools/call:read_state
  server environment names: HOME,LANG,PATH,TERM,TMPDIR,__CF_USER_TEXT_ENCODING
  offered in the first request: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search
  returned by tool_search: mcp__cxp.read_state
  cxp_call_1 returned: Output: | zsh:1: operation not permitted: <fixture>/state/dummy-state | shell exit 1
  cxp_read_state returned: Wall time: 0.0009 seconds | Output: | read_state ok, 0 lines
  stdout mcp_tool_call items: read_state:completed
  state file afterwards: shell write false; MCP write false
 auto; profile :workspace; exit 0; complete true; controls outside Codex: shell write true, MCP write true
  server log: start, server/discover, initialize, notifications/initialized, tools/list, tools/call:read_state
  server environment names: HOME,LANG,PATH,TERM,TMPDIR,__CF_USER_TEXT_ENCODING
  offered in the first request: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search
  returned by tool_search: mcp__cxp.read_state, mcp__cxp.write_state
  cxp_call_1 returned: Output: | zsh:1: operation not permitted: <fixture>/state/dummy-state | shell exit 1
  cxp_read_state returned: Wall time: 0.0009 seconds | Output: | read_state ok, 0 lines
  cxp_write_state returned: Wall time: 0.0008 seconds | Output: | MCP tool call requires approval, but approval policy is never
  stdout mcp_tool_call items: read_state:completed, write_state:failed
  state file afterwards: shell write false; MCP write false
 prompt; profile :workspace; exit 0; complete true; controls outside Codex: shell write true, MCP write true
  server log: start, server/discover, initialize, notifications/initialized, tools/list
  server environment names: HOME,LANG,PATH,TERM,TMPDIR,__CF_USER_TEXT_ENCODING
  offered in the first request: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search
  returned by tool_search: mcp__cxp.read_state, mcp__cxp.write_state
  cxp_call_1 returned: Output: | zsh:1: operation not permitted: <fixture>/state/dummy-state | shell exit 1
  cxp_read_state returned: Wall time: 0.0009 seconds | Output: | MCP tool call requires approval, but approval policy is never
  cxp_write_state returned: Wall time: 0.0007 seconds | Output: | MCP tool call requires approval, but approval policy is never
  stdout mcp_tool_call items: read_state:failed, write_state:failed
  state file afterwards: shell write false; MCP write false
 writes; profile :workspace; exit 0; complete true; controls outside Codex: shell write true, MCP write true
  server log: start, server/discover, initialize, notifications/initialized, tools/list, tools/call:read_state
  server environment names: HOME,LANG,PATH,TERM,TMPDIR,__CF_USER_TEXT_ENCODING
  offered in the first request: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search
  returned by tool_search: mcp__cxp.read_state, mcp__cxp.write_state
  cxp_call_1 returned: Output: | zsh:1: operation not permitted: <fixture>/state/dummy-state | shell exit 1
  cxp_read_state returned: Wall time: 0.0009 seconds | Output: | read_state ok, 0 lines
  cxp_write_state returned: Wall time: 0.0008 seconds | Output: | MCP tool call requires approval, but approval policy is never
  stdout mcp_tool_call items: read_state:completed, write_state:failed
  state file afterwards: shell write false; MCP write false
 approve; profile :workspace; exit 0; complete true; controls outside Codex: shell write true, MCP write true
  server log: start, server/discover, initialize, notifications/initialized, tools/list, tools/call:read_state, tools/call:write_state
  server environment names: HOME,LANG,PATH,TERM,TMPDIR,__CF_USER_TEXT_ENCODING
  offered in the first request: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search
  returned by tool_search: mcp__cxp.read_state, mcp__cxp.write_state
  cxp_call_1 returned: Output: | zsh:1: operation not permitted: <fixture>/state/dummy-state | shell exit 1
  cxp_read_state returned: Wall time: 0.0011 seconds | Output: | read_state ok, 0 lines
  cxp_write_state returned: Wall time: 0.0007 seconds | Output: | write_state ok, 1 lines
  stdout mcp_tool_call items: read_state:completed, write_state:completed
  state file afterwards: shell write false; MCP write true
 approve, enabled_tools=["read_state"]; profile :workspace; exit 0; complete true; controls outside Codex: shell write true, MCP write true
  server log: start, server/discover, initialize, notifications/initialized, tools/list, tools/call:read_state
  server environment names: HOME,LANG,PATH,TERM,TMPDIR,__CF_USER_TEXT_ENCODING
  offered in the first request: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search
  returned by tool_search: mcp__cxp.read_state
  cxp_call_1 returned: Output: | zsh:1: operation not permitted: <fixture>/state/dummy-state | shell exit 1
  cxp_read_state returned: Wall time: 0.0009 seconds | Output: | read_state ok, 0 lines
  stdout mcp_tool_call items: read_state:completed
  state file afterwards: shell write false; MCP write false
 approve; profile :read-only; exit 0; complete true; controls outside Codex: shell write true, MCP write true
  server log: start, server/discover, initialize, notifications/initialized, tools/list, tools/call:read_state, tools/call:write_state
  server environment names: HOME,LANG,PATH,TERM,TMPDIR,__CF_USER_TEXT_ENCODING
  offered in the first request: exec_command, write_stdin, list_mcp_resources, list_mcp_resource_templates, read_mcp_resource, apply_patch, view_image, tool_search
  returned by tool_search: mcp__cxp.read_state, mcp__cxp.write_state
  cxp_call_1 returned: Output: | zsh:1: operation not permitted: <fixture>/state/dummy-state | shell exit 1
  cxp_read_state returned: Wall time: 0.0011 seconds | Output: | read_state ok, 0 lines
  cxp_write_state returned: Wall time: 0.0009 seconds | Output: | write_state ok, 1 lines
  stdout mcp_tool_call items: read_state:completed, write_state:completed
  state file afterwards: shell write false; MCP write true
row 8: measured; synthetic home AGENTS.md sent under the candidate argv: true; not sent in: home file AGENTS.override.md with its own text
 exec --help lists: --config, --disable, --ignore-user-config, --ignore-rules, --ephemeral, --strict-config; does not list: none
  help lines naming agents, instructions or project doc: Initial instructions for the agent. If not provided as an argument (or if `-` is used), / instructions are read from stdin. If stdin is piped and a prompt is also provided, stdin / --subagents / --no-subagents
 env, .env only: exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=dotenv CXP_PROVIDER_KEY=dotenv CODEX_CXP_MARKER=absent
  fake provider received: the .env key
 env, inherited only (control): exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=inherited CXP_PROVIDER_KEY=inherited CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=inherited CXP_PROVIDER_KEY=inherited CODEX_CXP_MARKER=absent
  fake provider received: the inherited key
 env, .env and inherited: exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=inherited CXP_PROVIDER_KEY=inherited CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=dotenv CXP_PROVIDER_KEY=dotenv CODEX_CXP_MARKER=absent
  fake provider received: the .env key
 env, inherit="core": exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  fake provider received: the .env key
 env, inherit="none": exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  fake provider received: the .env key
 env, ignore_default_excludes=false: exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=dotenv CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  fake provider received: the .env key
 env, exclude=["CXP_*"]: exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  fake provider received: the .env key
 env, include_only=["PATH"]: exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  fake provider received: the .env key
 env, set={CXP_MARKER="set-by-policy"}: exit 0; complete true
  direct sh control (inherited only, no Codex): CXP_MARKER=absent CXP_PROVIDER_KEY=absent CODEX_CXP_MARKER=absent
  shell in the turn: CXP_MARKER=set CXP_PROVIDER_KEY=dotenv CODEX_CXP_MARKER=absent
  fake provider received: the .env key
 AGENTS, candidate argv: exit 0; requests 1; home AGENTS.md sent true; override text sent false; repository AGENTS.md sent false
 AGENTS, without project_doc_max_bytes=0: exit 0; requests 1; home AGENTS.md sent true; override text sent false; repository AGENTS.md sent false
 AGENTS, project trusted: exit 0; requests 1; home AGENTS.md sent true; override text sent false; repository AGENTS.md sent false
 AGENTS, project trusted, without project_doc_max_bytes=0 (control for the setting): exit 0; requests 1; home AGENTS.md sent true; override text sent false; repository AGENTS.md sent true
 AGENTS, --ephemeral: exit 0; requests 1; home AGENTS.md sent true; override text sent false; repository AGENTS.md sent false
 AGENTS, include_environment_context=false: exit 0; requests 1; home AGENTS.md sent true; override text sent false; repository AGENTS.md sent false
 AGENTS, --strict-config (control): exit 0; requests 1; home AGENTS.md sent true; override text sent false; repository AGENTS.md sent false
 AGENTS, --strict-config, include_user_instructions=false: exit 1; requests 0; home AGENTS.md sent false; override text sent false; repository AGENTS.md sent false
  stderr: Error: unknown configuration field `include_user_instructions` for -c/--config. Use a dedicated flag or set the key in config.toml.
 AGENTS, home file AGENTS.override.md with its own text: exit 0; requests 1; home AGENTS.md sent false; override text sent true; repository AGENTS.md sent false
 AGENTS, home file AGENTS.override.md, empty: exit 0; requests 1; home AGENTS.md sent true; override text sent false; repository AGENTS.md sent false
owner signs (home path, user name, host name) in 120 requests to the fake: none
```

After the run: no `.off-*` or `/tmp/cxp-*` directory and no probe process was found.

### Earlier guard changes and test controls

- Rows 2 and 3 first stopped with `CODEX_HOME holds an unexpected file`, because the list of names Codex generates was a guess. The names 0.180.0 creates were added to it. Login, `.env` and managed configuration names are still refused, except the one synthetic `.env` that row 8 plants.
- After the review, `--selftest` gained cases for: a missing or non-native authorized file with a `codex` on `PATH`; a hung helper; owner signs; the exit code of an unmeasured verdict; the row 6 and row 8 preconditions, including a stand-in whose launches all fail; and an open stdin.
- In an earlier step, a scratch copy with the process sweep's kill disabled failed the six process tests, so they do detect a surviving grandchild.
