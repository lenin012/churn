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
