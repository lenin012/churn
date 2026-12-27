# Codex workers: run ledger and evidence

## Ledger

The whole order may send at most 8 model prompts in at most 4 sessions, retries and earlier attempts included. `rerun.sh` reserves a row, and flushes it to disk, before it sends a prompt. A row that is reserved counts, whether or not the prompt arrived.

<!-- ledger:begin -->
| n | session | prompt | reserved (UTC) |
|---|---|---|---|

Totals: 0 prompts of 8, 0 sessions of 4.
<!-- ledger:end -->

Paid API credit spent: $0. No API key was set or used.

## Step 1 runs (no model prompt)

- 2026-12-27: the passive run, `sh spikes/codex-workers/rerun.sh`. Its output is below.
- 2026-12-27: by hand, `codex --version`, `--help` of each command, `codex features list`, `codex login status`, `codex debug models` (with and without `--bundled`), and reads of the public source. None sends a prompt.
- **A slip.** The first `codex --version` and `codex --help` went through the owner's `codex` shell function. With `CC_MODE` unset it takes the work branch, and adds `--profile work` and a gateway base URL, which was empty in that shell. `CODEX_HOME` was the personal home. Both commands only print text. Every later `codex` command set `CC_MODE=personal` or ran the binary directly.

## Passive output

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

A copy of `rerun.sh` in a scratch directory, with `packages` linked in:

```
no evidence.md beside it:          rc=1  ENOENT: no such file or directory, open .../codex-workers/evidence.md
ledger with a wrong total (9):     rc=1  unreadable ledger: totals
rerun.sh --live:                   rc=3  live mode is not written yet (step 3); nothing was sent
rerun.sh --bogus:                  rc=2  usage: sh rerun.sh [--live]
```
