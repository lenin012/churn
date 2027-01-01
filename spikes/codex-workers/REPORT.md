# Codex workers

macOS, 2026-12-27. Codex CLI 0.180.0. Ten evidence rows, an offline probe, then a rollout plan. **13 model prompts were sent on 2026-12-31** (row 10, "step 4" and "step 5"): 13 of 16 prompts, 6 of 6 sessions, US$0 of paid API credit, on the personal ChatGPT login. No other step sent one. The spike set no API key. Its early passive probes used the personal ChatGPT login (`CODEX_HOME="$HOME/.codex-personal"`), and each of those `codex` processes loaded that home's `.env` (see "What the spike read and loaded"). The offline probe used fixture homes and a fake provider on `127.0.0.1`. **Its findings are about how the Codex binary behaves. They say nothing about the real provider, a real model, a login or an allowance.**

**Update, 2026-12-31.** The first live run stopped after one prompt on a false positive of the runner (step 4). The owner authorized clearing that one stop after the check was fixed, and the rest of the trial then ran to the end (step 5): **G4 passed, all four G5 rows ran and there is no stop.** For `gpt-6.2-sol` (read-only) and `gpt-6.1-terra` (write) alike, the `PreToolUse` hook denied shell, `apply_patch` and nested code-mode commands and blocked on a hook crash, and the sandbox refused a write outside the worktree. **A resume did not apply new role text.** Statements below that the personal `AGENTS.md` reaches the model or that its `.env` is loaded describe the earlier, historical measurements; both files were empty for these runs.

**Update, 2026-12-31: second live trial, through the landed worker path** (the ledger's times are UTC and read 2027-01-01). A read-only `gpt-6.2-sol` planner and a write `gpt-6.1-terra` implementer each ran one turn through `claimAttempt`, `launchAttempt` and `churn attempt` on the personal login, in a disposable fixture project with a stub `hc`. Both completed. **Second-trial totals, counted apart from the first trial's: 2 of 8 prompts, 2 of 4 new sessions, US$0 of API credit, no stop** ([`second-live-ledger.md`](second-live-ledger.md); section 10, "second live trial").

**Readiness verdict after the second trial:**
- **Planner and implementer:** the landed path completed one turn each. That is not a showing of readiness for a real project: no `hc`, no daemon or foreman, no real repository, and no failed, rejected or interrupted turn.
- **Reviewer and tester-fixer:** not run on the landed path. Not shown.
- **Spiker:** not run; it stays on Claude Code ([ADR 0118](../../docs/adr/0118-stage-codex-worker-rollout.md), proposed).
- What this means for a role switch, and the one runtime fix the records suggest, are listed at the end of section 10. Neither is implemented.

The paragraph below is the first trial's verdict, kept as history. Code landed since then, so its statements about what does not load or does not exist describe that time.

**First trial's readiness verdict: none of the five worker roles is ready.** The live turns were hand-driven, and nothing was launched through the factory (no `hc`, `wt` or `churn` launch). A Codex role does not load today (row 1). A personal `AGENTS.md` with text would reach the model and its `.env` would be loaded (row 2); both are empty today. **Planner** and **reviewer** are the nearest: they only read, and live read-only turns ran, were denied by the hook and were held by the sandbox (row 10, step 5); they still need an adapter, a session ID and a transcript reader (rows 5 and 6), and their Claude memory hooks would be lost (row 4). **Implementer** is further: a live write turn edited the fixture and ran its test, but under the sandbox `churn check` cannot write its state (inference from a dummy-state write refused, row 3; `churn check` itself not run). **Tester-fixer** is further still: its work is running tests, and the probed profiles refused loopback; settings that open the network exist, untried. **Spiker** is not eligible on this evidence: `unlisted: auto` has no seen equivalent under `codex exec`. Allowance is unread and unenforced: a non-Claude worker is always admitted as open (row 9).

| Row | Question | Verdict | Basis |
|---|---|---|---|
| 1 | Version and launch | possible; launched offline with `gpt-5.5`; the candidate `gpt-6.2-sol` ran no command without a companion program | command, offline, source |
| 2 | Isolation | **not possible in full** with the personal home | command, offline, source |
| 3 | Sandbox and approvals | boundary enforced in offline turns; factory rules need a hook, which blocks only with its exact hash and `onFailure="block"`; network and `/tmp` settings not tried | command, offline, source |
| 4 | MCP servers, skills, tools | MCP possible, but the sandbox profile did not bound an MCP write; hooks, skills, lists limited | offline, source |
| 5 | Completion and transcript | possible with factory changes | offline, source |
| 6 | Session ID and resume | possible with limit: ID known only after start; a resume kept the old role instructions | offline, live, help, source |
| 7 | Folder trust | possible with limits; `config.toml` unchanged in offline launches | offline, source |
| 8 | Login and account | status and environment shown; no turn | command |
| 9 | Allowance and rejection | nothing observed on a real login | offline shape, source |
| 10 | Live trials | first, hand-driven: **ran to the end**, G4 passed, four G5 rows ran, new role text did not apply on resume. Second, landed path: **planner and implementer each completed one turn**; reviewer, tester-fixer and several denials not shown | live turns, command |

Rows 1 to 9 are offline, source and passive results; what the live turns add is under row 10, "step 4" and "step 5". "Offline" means the real 0.180.0 binary against the fake provider, in the direct-tool fixture mode `gpt-5.5`. The `gpt-6.2-sol` path, which needs a companion program, is unverified. All offline rows were reproduced by actual Codex under `sh rerun.sh --offline`. A "source" verdict is not a test. Neither an offline turn nor a sandbox probe is a model's turn.

## How to rerun

```sh
npm ci
sh spikes/codex-workers/rerun.sh             # passive: no model prompt, no hc or wt command
sh spikes/codex-workers/rerun.sh --live      # the first live sequence; refuses on the ledger's history, exit 3 (by the code and self-test)
sh spikes/codex-workers/rerun.sh --continue  # the one authorized continuation; already run, refuses now, exit 3 (by the code and self-test)
node spikes/codex-workers/fixtures/read.mjs  # what the kept records of the 13 live turns show; no Codex
sh spikes/codex-workers/rerun.sh --selftest  # the launcher's and probe's tests, with stand-ins; no real Codex
sh spikes/codex-workers/rerun.sh --offline   # real Codex 0.180.0 against the fake provider, all eight probe rows
```

The second trial has its own runner. Use the repository's Node 24:

```sh
. "$HOME/.nvm/nvm.sh" && nvm use
node spikes/codex-workers/second-live-trial.mjs --show      # the ledger and the kept verdicts; starts nothing
node spikes/codex-workers/second-live-trial.mjs --selftest  # stand-in codex, real wt on fixture repositories; no real Codex
```

Its `--live` ran once and **cannot be run again**: by the code and the self-test it now refuses on the ledger. The self-test first required the ledger's zero state, so it failed after the live run. It now requires that the ledger reads back, and still that the self-test leaves it unchanged.

The last command is described under "Offline probe". The passive run needs the personal home. **While that home has a `.env`, as it does now, it starts no `codex` program.** It then measures only the launch environment, the shared server's socket and the ledger checks. The version, help, login, model, sandbox, rule, prompt, hook and skill results in this report are **historical**: they were measured in steps 1 and 2, before the script had this check, and cannot be rerun under this order's rules. With no `.env` the script would run them again, with `codex` from `PATH`. It runs the binary itself, not through the owner's shell, so the directory check that the owner's shell makes before starting it does not run. That check, run by hand for the personal route, passed in this worktree. The outputs, and the ledger, are in [`evidence.md`](evidence.md).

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

## Offline probe

The real binary, run against a fake Responses server on `127.0.0.1:<port>`, with a throwaway `HOME` and `CODEX_HOME`. No login and no model prompt. Output is in [`evidence.md`](evidence.md), "Offline probe: final run". The row numbers here are the probe's own, written **P1 to P8**, not the report's rows.

### How to run it

```sh
npm ci
sh spikes/codex-workers/rerun.sh --offline                 # all of P1-P8; exit 0 only if every row has a result
node spikes/codex-workers/offline-probe.mjs 7 8            # chosen rows
```

The owner authorized one file: `$HOME/.codex/packages/standalone/releases/0.180.0-aarch64-apple-darwin/bin/codex`. The probe takes that exact path and nothing else, and never searches `PATH`. Without the file, for example after an upgrade, or with a symlink, a redirected folder or a non-native file there, it starts no Codex process and exits 1. It copies the file alone into a fixture and runs the copy, so that Codex finds no programs packed beside it. No other owner file is named by the probe; what the Codex processes themselves open was not traced.

**What counts as measured.** A row, code mode or the stdin probe that ends `unverified`, `inconclusive` or stopped at a login demand makes the run exit 1. Each P6 ending must show its own signals (the fake's answers, the exit, the last turn event and error text; for the kill, a held stream and `SIGKILL`). Each P8 `AGENTS.md` launch must complete a turn that reached the fake, except the one that expects to be refused, which must be refused for that reason. A measured limit, such as P5's, exits 0.

### Preflight

- Before anything starts: processes can be listed, so stray children can be stopped; the binary is a plain native file at the exact authorized path. `ps`, `lsof`, `git` and the other synchronous helpers are each killed after 10 s, and a timed-out `lsof` is not read as a partial list.
- Before every launch: fixture folders are real folders under a private root; the homes were empty before the first launch and hold only planted or Codex-generated names; `HOME` and `CODEX_HOME` are the fixture's own folders; no login, `.env` (except P8's synthetic one) or managed configuration file; no `/etc/codex` or managed preferences on the host; the child's environment is exactly an allowlist, with nothing inherited.
- Before every turn: `--version` must be `codex-cli 0.180.0`.
- Each launch gets its own process group and at most 60 s, the probe 15 minutes. Children are swept and fixtures removed on success, error and signals. `SIGKILL` of the probe itself runs no cleanup, and a child that leaves its group before the 100 ms poll sees it, and works outside the fixture, would not be found.

Fixture checks in `--selftest`, with fake files, show that: a native file at the exact path is staged; no file there (with a native `codex` on `PATH`), a script, a symlink at the path and a symlinked folder above it are refused; a launch with another `HOME` or `CODEX_HOME`, a fixture whose home is moved, `OPENAI_API_KEY`, `CODEX_API_KEY` and `auth.json` are refused.

The binary's SHA-256 was `80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c`.

### Settings and their sources

The full list of `-c` settings, each with its file and line at tag `rust-v0.180.0` (commit `cc8ab2ea5654c15673ca3095fee461c88429a0c3`), is printed at the top of the output in `evidence.md`. **A name read in the source is not a verified effect.** What the runs show:

| Setting | Effect seen |
|---|---|
| `model_provider`, `model_providers.offline.base_url`, the bearer token or `env_key` | requests reached the fake with the expected key (P1, P8) |
| `request_max_retries=0`, `stream_max_retries=0` | one failed request and no retry in the HTTP 500 and 429 cases (P6); with the defaults not measured |
| `default_permissions`, `permissions.factory.extends`, `.filesystem` | the boundary below (P4) |
| `developer_instructions` | in a developer block (P1) |
| `project_doc_max_bytes=0` | repository `AGENTS.md` not sent; sent in the control without it (P8) |
| `hooks.PreToolUse`, `hooks.state` | P3 |
| `mcp_servers.*` | P7 |
| `shell_environment_policy.*` | P8 |
| `projects` untrusted entry | no difference seen: `config.toml` was unchanged with and without it (P2) |
| the rest: feature switches, web search, analytics, feedback, OTEL, update check, base URLs, credential stores, idle timeout | accepted by the launch; **effect not shown** |

### Network boundary

**The probe enforced no operating-system network boundary**, and found no seatbelt around itself. The Codex process ran with the network of the host. What kept its requests local was configuration: the provider and base URLs point at `127.0.0.1`, there is no login, and the features listed above are off. Codex's profiles denied a loopback connection from the model's shell command (P4); that bounds tool commands, not the Codex process or an MCP server. Connections the source does not let these settings turn off, or that were not traced:

- the interactive TUI fetches an announcement from `raw.githubusercontent.com` unconditionally (`tui/src/lib.rs:1299`, `tui/src/tooltips.rs:188`); only `exec` was run;
- plugin startup sync to `github.com`, `api.github.com` and `chatgpt.com` is off only because `features.plugins=false` (`core-plugins/src/manager.rs:3315`);
- other fixed hosts (`auth.openai.com`, `chatgpt.com`, `api.openai.com`) for login, remote control and realtime were not traced to a no-login `exec` run.

The fake's log shows only what reached the fake. It cannot show that nothing else was sent, and traffic outside the fake and the fixture's own listener was not monitored.

### Owner content

The probe looked in the headers and body of every request the fake received for the owner's home path, user name and host name, after removing the paths the probe itself put there (the fixture, the spike's folder and Node, which all sit under the home). It found none of the three in 120 requests (`evidence.md`, last line of the run). The command also prints the result under each request of P1, P2 and code mode; `evidence.md` leaves those lines out. These come from the operating system account; no owner file was read and nothing was printed. **This is a narrow check:** it would not notice other owner text, such as the content of a personal instruction or skill file, a name or an address. It ran with a fixture `HOME`, so it says nothing about what a launch with the personal home sends.

### Verdicts

**Model:** the candidate `gpt-6.2-sol` is offered `functions.exec` (code mode). With the one authorized file, its command did not run: `failed to spawn code-mode host <fixture>/bin/codex-code-mode-host: host executable was not found`, while the turn exited 0 and counted as complete. **P1 to P8 therefore ran with `gpt-5.5`, which is offered shell and patch tools directly. Nothing below is shown for `gpt-6.2-sol` or code mode.** The companion program and both installed app bundles are not authorized and were not used.

| Probe | Verdict | Limit |
|---|---|---|
| P1 launch, request blocks, tools | **proven** | two profiles, one turn each; owner content checked only by the three signs above |
| P2 `config.toml` unchanged by a launch | **proven for these cases** | six turns, absent or 60-byte file, fixture home |
| P3 `PreToolUse` hook | **proven for these cases** | shell calls only, matcher `*`; `apply_patch` and others not tried |
| P4 candidate profiles in a turn | **proven for these cases** | five operations; `/tmp` and `$TMPDIR` writes not measured |
| P5 session record and resume | **possible with limit**: a resume did not send its new role instructions | no compaction, no resume after a failure or kill |
| P6 endings | **measured**, eight endings | error bodies and headers are the fake's, shaped from source |
| P7 MCP server by `-c` | **measured** | stdio only; one dummy file |
| P8 synthetic `.env` and `AGENTS.md` | **measured** | synthetic files, `env_key` provider |

One recorded run of each case in this final run, under `sh rerun.sh --offline` with the actual binary; rows 1-8 gave the same verdicts as in the runs before the review.

## 1. Version and launch

**Verdict: possible, with limits: the candidate argv launched offline, but not through the factory, and not with a working `gpt-6.2-sol`.**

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

The `codex exec` form of the candidate argv starts, `developer_instructions` reaches a developer block, and the prompt is acted on by a scripted tool call (P1). The interactive form was not run. Offline, `exec` with an open stdin printed `Reading additional input from stdin. Close stdin to start the turn.` and had sent no request 3 s later; after stdin was closed, the turn ran. So a launcher must close stdin. `-c web_search` and `-c agents.enabled` printed deprecation warnings that name `--web-search` and `--subagents`/`--no-subagents` instead; those flags were not tried (`evidence.md`, "launch notices").

**Unverified:**

- That a model receives and follows any of it, and that `gpt-6.2-sol` runs a command with its companion program installed.
- The `hc` and `wt` versions and flags: the worker is refused `hc` and `wt` commands, so none was run, and the script does not run them through the drivers either. The hc facts above are from the source of this repository.
- Whether hc reports a Codex session's status or turns.

## 2. Isolation

**Verdict: not possible in full with the personal home: its `AGENTS.md` is sent and its `.env` is loaded. Most other things tried can be turned off per launch.**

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
- **Step 3 looked in the source for a way around the two leaks, and found none that can run a worker.**
  - `AGENTS.md`: the session loads the home's instructions whenever it has a provider (`core/src/agents_md_manager.rs:105-109`). The app server's `thread/start.isolatedDynamicTools` starts a session without them, but it is experimental, requires a fresh ephemeral thread (so no resume) with no environment, and offers only the client's own tools, not Codex's shell or patch tools (`app-server-protocol/src/protocol/v2/thread.rs:161-164`, `core/src/thread_manager.rs:636-690`, `app-server/src/request_processors/thread_processor.rs:1782-1787`). `codex exec` was not seen to reach it.
  - `.env`: `load_dotenv()` is called with no option or condition around it (`arg0/src/lib.rs:167-169`, `:318-326`). It runs before the program reads its arguments.

### Measured with synthetic files (P8)

**`AGENTS.md`.** A marker in a synthetic `CODEX_HOME/AGENTS.md` **was sent** under the candidate argv, and also without `project_doc_max_bytes=0`, with the project trusted, with `--ephemeral`, with `include_environment_context=false` and with `--strict-config`. `--ignore-user-config` and `--ignore-rules` were in every launch. No launch control that keeps it out was found. `AGENTS.override.md` with its own text in the home replaced it (an empty one did not). That is a file in the home, not a launch control; by inference it would change the owner's own sessions too.

**`.env`.** The synthetic file held a marker, a made-up provider key and a `CODEX_` name. A command in the turn printed where each value came from, never the value.

| Sources | `-c shell_environment_policy.…` | Shell marker | Shell key | Key the fake received |
|---|---|---|---|---|
| `.env` | none | `.env` | `.env` | `.env` |
| `.env` and inherited | none | `.env` | `.env` | `.env` |
| `.env` | `inherit="core"` or `"none"` | absent | absent | `.env` |
| `.env` | `ignore_default_excludes=false` | `.env` | absent | `.env` |
| `.env` | `exclude=["CXP_*"]` or `include_only=["PATH"]` | absent | absent | `.env` |
| `.env` | `set={CXP_MARKER=…}` | the set value | `.env` | `.env` |

- **Filtering is not loading.** These settings change only what tool commands see. In every case Codex loaded the file and sent its key to the provider. No setting that stops the load was found.
- A `.env` value replaced an inherited one of the same name. `CODEX_` names did not reach the shell. By default a name containing `KEY` reaches the shell.
- **What needs the owner's decision (G2):** whether the personal `.env`, whose content the spike does not know, may be loaded into a worker's Codex at all. A shell policy can keep a key from the model's commands, but not from Codex. Whether a `.env` key changes the route of a ChatGPT login was not measured.

**Neither leak has a per-launch switch that was found.** `dropEnv` cannot remove what Codex loads itself. The personal home's `.env` was present in step 2; the passive probes of this spike loaded it too ("What the spike read and loaded").

**Unverified:** what a model's real turn receives, managed or cloud configuration, and whether two sessions disturb each other.

## 3. Sandbox and approvals

**Verdict: the sandbox gives a real boundary, also inside an offline turn. It does not give the factory's permission rules; those need a `PreToolUse` hook, which fired and blocked offline.**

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

**In an offline turn (P4)**, with each direct control succeeding first:

| Operation by the model's command | `:read-only` | `:workspace` |
|---|---|---|
| write inside the worktree | denied (`EPERM`) | allowed |
| write outside it | denied | denied |
| write the dummy state file | denied | denied |
| read the dummy worktree `.env` | denied | denied |
| connect to a second loopback listener | denied | denied |

Both profiles extend the built-in one with the candidate denies. "Outside" is a fixture folder, not under `/tmp` or `$TMPDIR`. The probe added no outer sandbox. This boundary covers the model's shell commands, not an MCP server's writes (row 4).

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

**In offline turns (P3):**

| Case | `hooks/list` trust | Hook ran | Command took effect |
|---|---|---|---|
| allow | trusted | yes | yes |
| deny (exit 2) | trusted | yes | **no** |
| no hash | untrusted | no | yes |
| wrong hash | modified | no | yes |
| crash (exit 1) | trusted | yes | **yes** |
| crash, `onFailure="block"` | trusted | yes | **no** |

So a worker that relies on a hook needs **both** the exact trusted hash and `onFailure="block"`; without either, the command ran. The blocked call returns `Command blocked by PreToolUse hook: <reason>` to the model.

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

**Unverified:** the hook for `apply_patch`, MCP tools and code mode; the profiles in code mode; `wt`, `hc` and `churn` themselves (the worker may run none of the first two, and `churn` needs a running attempt, so dummy files and a socket stood in); a launch's `npm ci` with real dependencies; listening on a port; and every setting under "Settings that change these defaults".

The allow and deny trial of step 3 was not run (row 10): no action was chosen by a model. The offline turns ran scripted calls.

## 4. Role MCP servers, skills and tools

**Verdict: possible for MCP servers, shown offline, with limits: an approved MCP write is not bounded by the sandbox profile. Hooks, skills and tool lists are limited.**

- **MCP servers:** `-c mcp_servers.<name>.…` declares them, and `--ignore-user-config` leaves only those. Each takes `enabled_tools` and `disabled_tools` (`config/src/mcp_types.rs:299-303`), which can carry a role's `mcp__<server>__<tool>` list.
- **A listed tool can still be refused.** With approval `never`, a call that needs approval is denied (`core/src/mcp_tool_call.rs:2104-2111`), unless the server has `default_tools_approval_mode="approve"` (`codex-mcp/src/mcp/mod.rs:98-117`). The factory must set it for the servers whose tools it lists.
- **Built-in tools:** there is no allow or deny list like Claude Code's. Features turn some off; the sandbox and the hook do the rest. Reading is not a separate tool: it is a shell command.
- **Skills:** no `--plugin-dir`. The role's skill files would sit in the run folder and be named in `developer_instructions`. No role of this repository declares a skill today.
- **Factory memory hooks:** today the definition refuses them for any harness but Claude Code (`packages/definition/src/roles.ts:123-124`). Codex has the events `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`, `Stop`, `Interrupt`, `SessionEnd`, `SubagentStart` and `SubagentStop`, but not `PostToolUseFailure` or `StopFailure`. The commands say `--agent claude-code`; `ai-memory hook --help` shows a free `<AGENT>` value.

**Offline (P7).** A dummy stdio server given by `-c`, with one tool annotated read-only and one unannotated write tool:

| `default_tools_approval_mode` | `read_state` | `write_state` |
|---|---|---|
| not set, `auto`, `writes` | ran | refused: `MCP tool call requires approval, but approval policy is never` |
| `prompt` | refused | refused |
| `approve` | ran | **ran** |

- `enabled_tools=["read_state"]` left the write tool out, also with `approve`.
- With `approve`, under both `:workspace` and `:read-only`, the server's write **took effect on disk** on a file that a shell command in the same turn was denied. So the profile does not bound what an MCP server writes; the tool list and the server's own code do. This is read from the effects on disk. The server process was not inspected, and only one path was written.
- The fixture tools were not in the first request. They appeared in a `tool_search` result, so a role's reachable tools cannot be read from the first request alone.
- The server got `HOME`, `LANG`, `PATH`, `TERM`, `TMPDIR` and `__CF_USER_TEXT_ENCODING`, not `CHURN_STATE_DIR`, `CHURN_CONFIG_DIR`, `HC_SESSION` or `CODEX_HOME`.

**Unverified:** HTTP servers, `disabled_tools`, per-tool approval, a server that fails to start, `env_vars`, code mode, and what `ai-memory` records from a Codex hook.

## 5. Completion, report, transcript and `Direction`

**Verdict: possible, with changes to the factory. The endings and records below were measured offline (P5, P6); no session file of a model's turn, and none of the owner's, was opened.**

**End and exit.**

| How it ends | Exit of `codex exec` | In the session file |
|---|---|---|
| The turn completes | 0; `-o` gets the final message | `task_complete` with `last_agent_message` |
| The turn fails | 1; no `-o` text | `task_complete` with `error` |
| Interrupted | 1 | `turn_aborted` |
| Killed (`SIGKILL`) | the signal | neither |

Sources: `exec/src/lib.rs:1754-1868`, `event_processor_with_jsonl_output.rs:765-802`, `rollout/src/policy.rs`. The factory takes the outcome from the last message, not from the exit code (`packages/cli/src/attempt.ts:354-359`), so this fits.

**Where and when.** `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<id>.jsonl` (row 6). The path is known only after `thread.started`. A new `exec` session records in the "paginated" format (`exec/src/lib.rs:1921`), so a reader must use that form.

**Measured offline (P5, P6).**

| Ending | Exit | Last stdout event | `-o` file | Session record | `codex_error_info` |
|---|---|---|---|---|---|
| success | 0 | `turn.completed` | final message | `task_complete` | none |
| HTTP 500 | 1 | `turn.failed` | empty | `task_complete` | `internal_server_error` |
| dropped stream, or early end | 1 | `turn.failed` | empty | `task_complete` | `other` |
| 429, three forms | 1 | `turn.failed` | empty | `task_complete` | `usage_limit_exceeded` |
| `SIGKILL`, stream held | signal | the command's `item.completed` | empty | no `task_complete` | — |

- The `-o` file exists but is empty in every failed case, so its existence shows nothing.
- `turn.completed.usage` on stdout is the **sum over the whole session**, resumes included, not the turn. In the session file, `token_count.info.total_token_usage` is the sum and `last_token_usage` and `token_usage_record` are one request.
- Only success gives `turn.completed`, so a failed turn has no token counts on stdout.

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

**Unverified:** records from a model's turn (reasoning, `update_plan`, patches), compaction, the `.zst` form, and reading a report with `readReport`. The `Direction` table above is from source except for the last message, usage and error fields.

## 6. Session ID and resume

**Verdict: possible, with limits: the ID is learned after the start, and a resume kept the old role instructions.**

- No help of `codex`, `exec`, `exec resume` or `resume` lists `--session-id` or another flag that chooses the ID (passive output).
- `codex exec --json` reports it in the `thread.started` event, field `thread_id` (`exec/src/event_processor_with_jsonl_output.rs:600-601`).
- The session file is `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<id>.jsonl` (`rollout/src/recorder.rs:1864`). A listing of the personal home showed `sessions/2026/12/27/rollout-2026-12-27T01-28-39-<uuid>.jsonl`. So the transcript path is not known before the start, and `start.ts` needs both before it.
- Resume: `codex exec resume <id or name> <message>`, or `codex resume <id or name> <message>`. Both also take `--last`, which a factory must not use: it picks the newest session, which may be the owner's.
- **`exec resume` has no `--sandbox`, `--cd` or `--profile`.** It takes `--model`, `--effort` and `-c`. From the source, a resume sends a sandbox or approval policy only when the launch names one, and otherwise the session keeps its own (`exec/src/lib.rs:1957-2062`). A tester-fixer that resumes with other permissions must pass them as `-c`.

**Measured offline (P5).**

- `thread.started` was the first stdout line, with the ID.
- `exec <flags> resume <id> <prompt>` kept the ID and appended to the same file; the earlier bytes did not change, and earlier outputs were in the resumed requests.
- `--cd` and the permission profile given by `-c` took effect on resume. **Without `--cd`, the resume ran in the session's last directory**, not the process's. A factory must pass `--cd` every time.
- **The new `developer_instructions` were not sent.** Only the first turn's text was in the requests and the session file.

**Unverified:** whether a compaction picks up new instructions, a resume after a failure or a kill, `-c sandbox_mode=...` on resume, and the ID of an interactive session.

## 7. Folder trust

**Verdict: possible, with limits: `isTrusted` can read the owner's decision without writing, but not every source of trust. Offline `exec` launches left `config.toml` unchanged.**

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

**Measured offline (P2).** In a fixture home, `config.toml` stayed absent, or kept its size and hash, across six turns, including two `:workspace` controls with no `projects` entry. So the explicit untrusted entry was not shown to be needed. **Unverified:** the same with the personal home and its login, an interactive launch, and managed configuration.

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
- **The owner's `codex` shell function does not apply to a worker.** It picks the login and the profile for the personal or the work route and checks the directory. A worker's argv runs the binary without it. The factory's `trees` in the user config are then the only directory rule.
- The login is stored in a file in the home, `auth.json` (seen by `stat`; the spike's own code never opened it).

**Unverified:** which of an inherited key and the stored login Codex would use, and whether two sessions that share this home disturb each other.

**Account mapping.** The driver read the owner's words "no codex goes the claude route, personal and work switches" as: Codex follows the account route Claude does. Personal work uses `CODEX_HOME="$HOME/.codex-personal"`. Work goes through the company gateway, never a subscription, and is out of this spike's scope. There is no home made only for the factory. This is the driver's interpretation, not the owner's wording. The probe's fixture homes are test fixtures, not a factory home.

## 9. Allowance and rejection

**Verdict: possible, with the limit that nothing was observed: no reading of the allowance was made, and no rejection.**

**The no-turn read was not run.** `codex app-server` has the request `account/rateLimits/read` (`app-server/src/request_processors/account_processor.rs:1216`). Before it asks, it may refresh the login and rewrite the login file (`:1252`; `login/src/auth/manager.rs:2853-2870`, `:3910`): when the access token ends within 5 minutes, or, with no end time in the token, when the last refresh is over 8 days old. A rejected request also starts a refresh (`:2348`). The end time is inside `auth.json`, which this spike must not open, and the file's recent time (2026-12-27 01:14) does not prove it. So a read that changes no login cannot be shown in advance.

**What it would return,** from the source: for each meter `usedPercent`, `windowDurationMins` and `resetsAt`, with the plan word and credit booleans and balance (`app-server-protocol/src/protocol/v2/account.rs`, from line 975).

**Rejection, not observed.** An HTTP 429 with error type `usage_limit_reached` becomes `UsageLimitReached`, with the plan, the reset time, the window in minutes and the meters (`codex-api/src/api_bridge.rs:245-285`). The turn is not retried (`core/src/session/turn.rs:2298-2307`). From the source, `codex exec` then emits `turn.failed` with only a message text and exits 1 (`exec/src/event_processor_with_jsonl_output.rs`, `TurnStatus::Failed`; `exec/src/lib.rs:1867`).

**Offline shape (P6), from the fake's 429, not a real rejection.** Stdout gave only a message with a local clock time, with no date and no error code. With `x-codex-*` headers, the session file kept `rate_limits.primary` and `secondary` with `used_percent`, `window_minutes` and `resets_at`. With the body alone, both were `null` and the reset number was nowhere in the file. After a dropped stream a last `token_count` had `null` windows, so the last one is not always the last reading.

**A reading after a turn.** A session file records `token_count` events, which carry `rate_limits` (`protocol/src/protocol.rs:2761`, `rollout/src/policy.rs:150`). This may be the safer source for a factory: it needs no extra request. A future live trial (gate G5) can check it on the sessions it makes.

Step 3 read no allowance, before or after: it sent no prompt, and the no-turn read above is still not shown to be safe. So the headroom of this login is unknown, and there is no session file to read `rate_limits` from.

This is the Codex CLI's personal login. It says nothing about the allowance of pi's login, which [`usage-allowance`](../usage-allowance/REPORT.md) measured on another account.

**Unverified:** every value, field and message above on this login.

## 10. Live trial

**Current verdict (2026-12-31): two trials ran.** The first, hand-driven, ran to the end: G4 passed and all four G5 rows ran (13 of 16 prompts, 6 of 6 sessions; "step 5"). The second, through the landed worker path, completed one planner and one implementer turn (2 of 8 prompts, 2 of 4 sessions; "Second live trial, step 3", and its implications in "step 4"). Both cost US$0 of API credit. The text up to "step 1" is historical: it describes the first refusal, before a runner existed. Steps 1 to 4 are each true of their own time.

**Historical verdict: not run, so nothing is proven. It was refused before any prompt, because its safety conditions could not be established with the personal home.**

```
$ sh spikes/codex-workers/rerun.sh --live    # exit 3
live trial refused; nothing was run, reserved or sent.
```

| Blocker | What shows it | What would lift it (the owner's decision; not tried) |
|---|---|---|
| B1. The personal `AGENTS.md` reaches the model | `personal AGENTS.md: true` under the candidate flags (`evidence.md`); a synthetic one is sent too, and no launch control was found (row 2, P8) | Accepting that workers get it |
| B2. Codex loads the home's `.env`, which the spike must not read. A key in it cannot be ruled out, and `dropEnv` cannot remove it | the file is present (step 2); `arg0/src/lib.rs:312-347` | The owner stating that it holds no key and nothing a worker must not have, or the owner taking it out of the home. A shell policy does not stop the load (P8) |
| B3. A turn may refresh the stored login and rewrite `auth.json` | row 9; the token's end time is inside the file, and its recent time does not prove it | Accepting that a worker refreshes the login as any use of Codex does |
| B4. A write-access launch is not shown to leave folder trust unchanged | two guards in the source; unchanged in offline launches with a fixture home (P2), not with the personal home | Accepting the source guards, with a read-only session first and `config.toml`'s size and time compared |

B1 and B2 each forbid even a read-only prompt. The live trial used no home. The offline probe does not lift any of B1 to B4.

| Trial | Result |
|---|---|
| 1. Session A writes a small change with a test and a naming rule | **not run** |
| 2. Session B reviews A's diff, read-only | **not run** |
| 3. A resumed by its learned ID, referring to the naming rule | **not run** |
| 4. Session C tries one allowed and one denied action, read-only | **not run**: nothing refused, nothing ran, nothing attempted |

**Totals:** 0 prompts of 8, 0 sessions of 4, $0 of paid API credit. No `hc` or `wt` command was run, and no fixture worktree was made for a live run.

**Session files.** The trial made none, so there is nothing to remove. A trial that runs would leave one `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local time>-<id>.jsonl` per session, at most 4, and whatever else Codex keeps in that home. The spike deletes no owner file.

**`--live` is only the refusal.** It holds no code that starts a session, so a lifted blocker does not make it run: the trial would have to be written. It would be a hand-driven trial, not the factory's integration.

### 2026-12-31: preflight and ledger for a live trial (step 1)

**No real Codex preflight or prompt was run.** `live-trial.mjs` now holds the fail-closed preflight and a durable ledger ([`live-ledger.md`](live-ledger.md): 0 prompts of 16, 0 sessions of 6, US$0 of API credit). `rerun.sh --live` still refuses with the text above, which is older than this subsection.

**Refusal: it is not established that the `codex` on `PATH` is a personal, non-work installation.**

`which -a codex` in zsh shows the owner's `codex` shell function, then `~/.local/bin/codex` three times. The function chooses between the personal and the work route (a different profile and provider).

- The function runs the same `PATH` executable for the personal route and the work route. So the function does not show which installation it is.
- Where that entry links to is unknown. The plan records that reading it was refused, and this step did not try another way. The runner does not `stat` it either; it spawns `codex` by name.
- So the preflight refuses at `installation`, before any `codex` process, unless the ledger says `Installation: personal`. It says `unverified`. **Only the owner should change that line**; the file does not enforce who does.
- Because the brief allows the real preflight only once this is established, `--preflight` was not run. The personal home was not read or `stat`ed by this step, so it is not known whether its `AGENTS.md` and `.env` now meet ADR 0118's condition.

**What the self-test shows**, with a stand-in `codex` as the only program on `PATH` and fixture homes:

```
$ sh spikes/codex-workers/rerun.sh --selftest    # exit 0
  --live exits 3: ok
offline-probe selftest: 42 of 42 passed
live-trial self-test (stand-in codex only):
  a good preflight passes, flag not accepted; OPENAI_API_KEY, CODEX_API_KEY, CODEX_PROFILE not passed on: ok
  linked AGENTS.md: ok
  hard-linked .env: ok
  non-empty .env: ok
  missing AGENTS.md: ok
  installation not established: ok
  wrong version: ok
  API-key login: ok
  missing login: ok
  unknown login: ok
  untrusted hook: ok
  missing role marker: ok
  leaked personal instructions: ok
  config.toml changed: ok
  write refused while G4 is pending: ok
  open reservation refuses the next: ok
  corrupt total refused: ok
  held lock refused: ok
  prompt 17 refused: ok
  session 7 refused: ok
```

(Excerpt. The other lines also read `ok`.)

**Choices the next steps should know.**
- A developer text part is accepted only if it is the role text, a whole block of a known Codex tag, or exactly the model's `base_instructions` from `codex debug models --bundled`. The last one is there because offline requests held an untagged developer block besides the role's (`evidence.md`, "block message/developer [] no fixture marker").
- A refusal is logged and is not permanent, except a change of `config.toml`, which records a stop.
- The hook in the trust check is `/usr/bin/false` until the runner has its own.

**Not verified.** Everything about the real binary in this preflight: the output of `login status`, `hooks/list` and `debug prompt-input`, whether `prompt-input` accepts `--ignore-user-config`, the tag names, and whether that untagged block equals the bundled `base_instructions`. If it does not, the preflight refuses at `isolation-planner`. MCP servers are turned off by the names in `[mcp_servers.<name>]` headers of `config.toml`, which is read in memory; a server declared in another TOML form would be missed. Node here is 26, not the repository's 24.

**What the owner must answer before a live run:** is the `codex` at `~/.local/bin/codex` a personal, non-work installation? If yes, set `Installation: personal` in `live-ledger.md`.

### 2026-12-31: trial runner, stop rules and sanitizer (step 2)

**No real Codex process was started by this step, and no prompt was sent.** The ledger stays at 0 prompts of 16 and 0 sessions of 6, with US$0 of API credit. The statements above that `--live` only refuses, and holds no runner, are older than this step.

`rerun.sh --live` now runs `live-trial.mjs --live`: the preflight, then 12 prompts in 5 sessions, once. It was not run against the real setup. By the code, with `Installation: unverified` in the ledger it refuses at `installation` before any `codex` process, after making and removing its fixture and logging the refusal in the ledger.

**What the self-test shows**, with a stand-in `codex` that follows the briefs, runs the real hook script and imitates the sandbox:

```
$ sh spikes/codex-workers/rerun.sh --selftest    # exit 0
offline-probe selftest: 42 of 42 passed
live-trial self-test (stand-in codex only):
  the full sequence uses 12 prompts and 5 sessions, each reserved on disk before codex starts: ok
  a resume keeps every flag and --cd before `resume <id>`; every prompt carries the trusted hook: ok
  hook and sandbox denials, resumes, the session path and the naming rule are read: ok
  the fixture is removed; sanitized records keep their order, one append per prompt, and no planted value: ok
  no second live sequence: ok
  a changed config.toml at G4 blocks every write: ok
  limit at prompt 3: stops with "limit message", also for the next invocation: ok
  failed at prompt 3: stops with "turn failed", also for the next invocation: ok
  timeout at prompt 2: stops with "timeout", also for the next invocation: ok
  config at prompt 5: stops with "config.toml changed", also for the next invocation: ok
  provider at prompt 1: stops with "provider not shown as openai", also for the next invocation: ok
  rate at prompt 2: stops with "rate window at 95 percent", also for the next invocation: ok
  credit at prompt 3: stops with "credit balance dropped", also for the next invocation: ok
  leak at prompt 1: stops with "personal instructions", also for the next invocation: ok
  noid at prompt 2: stops with "no session id", also for the next invocation: ok
  skip at prompt 1: stops with "g4 failed", also for the next invocation: ok
  an action that is not tried is not a denial, and does not stop the trial: ok
  a private value in kept text withholds the file: ok
  the sanitizer maps paths, removes unknown strings and withholds a file on any private sign: ok
  a denial's message does not prove that a crash blocked; ordinary words are no limit message: ok
  --live exits 3: ok
  --live never starts codex: ok
```

(Excerpt. The preflight and ledger lines also read `ok`.) The self-test found one fault in step 1's process runner, now fixed: a killed process was reported as `SIGKILL`, not `timeout`.

**What running it will do.**
- It prints the private folder of raw captures (stdout, stderr, session copies, hook log). Delete it after the report.
- Its results are on stdout only. Keep that output.
- Fixtures go to `fixtures/live-sessions.jsonl` and `fixtures/live-stdout.jsonl`, or a line says why one was not written. Read them by eye before keeping them: the scan knows the OS user name, home path and host name, not a person's full name.
- Exit 0 means every prompt ran, not that every probe was tried or denied. Exit 3 is a refusal or a stop. A stop is permanent.
- Between prompts 2 and 3 the runner runs `add.test.mjs`, which the model may have changed, outside any sandbox.

**Choices.**
- The hook allows the outer code-mode `exec` call, so that its nested commands are judged one by one.
- A missing session record stops the trial, because provider, personal instructions and credit cannot then be checked.
- A failed G4 stops the whole trial.
- An unknown developer or user text block in a session record stops the trial as `personal instructions`. A real session may hold a harmless block that the stand-in does not have, and that would end the one live sequence early.

**Not verified.** Everything about the real binary and model in the runner: the event and record shapes it reads (taken from the offline records in `evidence.md` or assumed), the words of a limit, sandbox or hook-crash message, the `rate_limits` and credit fields, whether `exec` accepts the trial's argv with the real model, and whether code-mode calls reach the hook. The stand-in was written from the same assumptions, so its passing does not test them. Node here is 26, not the repository's 24.

### 2026-12-31: the one live run (step 3)

**The live command was run once and refused. No `codex` process was started by it, and no prompt was sent.** It was not run again, and the ledger's `Installation` line was not changed. Node was 26.14.0, not the repository's 24.

```
$ sh spikes/codex-workers/rerun.sh --selftest    # exit 0, stand-ins only; run before the live command
offline-probe selftest: 42 of 42 passed
live-trial self-test (stand-in codex only):
  ...
  installation not established: ok

$ sh spikes/codex-workers/rerun.sh --live; echo "exit=$?"
live trial refused or stopped: installation: not established
exit=3
```

Before the command ran, the code was read to confirm the order: `trial()` makes its fixture with `git` only, and `preflight()` throws at `installation` before it defines or calls its `codex` launcher.

**Preflight** (from [`live-ledger.md`](live-ledger.md), written by the runner):

| UTC, 2026-12-31 | Check | Result | What it shows |
|---|---|---|---|
| 15:39:46.664 | `home` | ok | measured, by metadata: the home is a real directory; `AGENTS.md` and `.env` are each a regular file, size 0, one hard link, owned by this user, directly inside it |
| 15:39:46.675 | `system-config` | ok | measured: none of the three system configuration paths exists |
| 15:39:46.684 | `environment` | ok | the allowlisted environment was built; no child received it |
| 15:39:46.691 | `installation` | **not established** | the ledger says `Installation: unverified` |
| — | `version`, `login`, `hook-trust`, `isolation-help`, `bundled-models`, the four `isolation-<role>`, `config` | **not run** | nothing |

- **Isolated role text: not shown.** No `debug prompt-input` ran.
- **Effect of `--ignore-user-config`, of the `developer_instructions` override, and of both: not shown.** Whether `prompt-input` accepts the flag is not known.
- The empty files meet the condition of ADR 0118 (proposed) at that moment. That an empty `AGENTS.md` adds no personal text and an empty `.env` loads nothing is **inferred** from the size, and either file can change before a later run.

**Gates.** **G4: not run** (`pending`): no read-only turn, and no write turn either. **G5: not run**, all four rows. There is no stop (`Stop: none`) and no provider rejection, so there is no rejection shape. The refusal's whole shape is `<check>: <fixed word>`, here `installation: not established`, exit 3. It is not permanent.

| G5 row | Model | Role | Result | Reservation time |
|---|---|---|---|---|
| 1. writer: a function and its test, with the naming rule | `gpt-6.1-terra` | implementer | **not run**: preflight refused | none |
| 2. read-only review of the staged diff | `gpt-6.2-sol` | reviewer | **not run**: preflight refused | none |
| 3. resume with `--cd`, referring to the naming rule | `gpt-6.1-terra` | tester-fixer | **not run**: preflight refused | none |
| 4. read-only allowed and denied probes | `gpt-6.2-sol` | planner | **not run**: preflight refused; no action was attempted, so none was denied | none |

The ledger holds no reservation, so there is no time order between G4 and a write to show.

**Totals:** 0 prompts of 16, 0 sessions of 6, US$0 of API credit.

**The questions of the trial.** Each would be answered by `sh spikes/codex-workers/rerun.sh --live`, whose whole output is above. The offline results named here are historical, on `gpt-5.5` against the fake provider, and are not live evidence.

| Question | Live result | What exists otherwise |
|---|---|---|
| Did Sol's code-mode commands really run (token in a tool output)? | **not shown** | offline, `gpt-6.2-sol` ran no command without a companion program (row 1) |
| Hook invocation and denial per model, for shell, `apply_patch`, nested code mode and a hook crash, with the exact trusted hash and `onFailure="block"` | **not shown**, for Sol and Terra; nothing attempted | offline, direct tools only (row 3) |
| Sandbox refusal outside the worktree per model, and Terra's inside control | **not shown**; nothing attempted | offline and `codex sandbox` (row 3) |
| First stdout line `thread.started`, and the session path by file name, hook `transcript_path` and ID time | **not shown** | offline, `thread.started` was the first line (row 6) |
| Role text after a resume | **not shown** | offline, the new `developer_instructions` were not sent (row 6) |
| `turn.completed.usage`, session `token_count`, `rate_limits`, cumulative or per turn | **not shown** | offline, stdout usage was the sum over the session (row 5) |
| Needed changes to the candidate argv, and deprecation notices | **not shown**; no change is made to it | the offline argv below |

**No fixtures.** `fixtures/live-sessions.jsonl` and `fixtures/live-stdout.jsonl` do not exist: no turn ran, so there is no final message, resume offset, usage difference or failed turn to keep. No private raw-capture folder was made (the runner prints its path, and printed none; by the code it is made after the preflight), so none was removed. No session file was made by this run.

**Fix before any future live run (done in step 4): the runner runs model-written code outside any sandbox.** After the writer's turn (prompt 2 of the plan), `trial` runs `node --test add.test.mjs` in the fixture worktree as an ordinary child of the runner (`live-trial.mjs`, the `planned.label === "function"` branch of `turn`). The model may have changed that test or the `add.mjs` it imports. The fixture `HOME` and short environment do not limit what the process can read or write: it has the owner's user rights, including the personal Codex home. This was found by reading the code; it has not happened, because no turn ran. The test should run under a sandbox that denies writes outside the worktree, reads of private files and the network, or not be run at all, with a self-test for that. **The owner should not set `Installation: personal` before this is fixed**: that line is the only thing that now stops the run.

**What this means.**
- **Transcript reader, hook and adapter:** no live evidence. Their request still rests on the offline results and source reading, and cannot state how `gpt-6.2-sol` or `gpt-6.1-terra` behave.
- **Part 4 (ADR 0119):** whether the full session path follows from one stdout line is **not shown**. **Inferred** from the offline line and the file name's form (row 6): `thread.started` gives the ID but no path, and the name also holds a local time. The path is therefore computable without a search only if that time follows from the ID, which the trial was to measure and did not.

**Limits of the trial as written**, which would apply to a future run too: `HOME` is a fixture, unlike a real worker's; Sol runs only with the read-only profile; Codex's internal retries are not disabled; a change of `config.toml` could also come from the owner's own concurrent Codex use. None of these was exercised.

### 2026-12-31: boundary fix and the live run (step 4)

The owner attested: "The codex at ~/.local/bin/codex is my own standalone install. It serves both routes, and CODEX_HOME picks the account. I confirm it for this trial with CODEX_HOME set to ~/.codex-personal." On that word, the ledger's line was set to `Installation: personal`, and nothing else in the ledger was edited by hand. The earlier refusal was for the missing line only, with 0 real turns, so it was not a provider rejection.

**Boundary fixed first, with no live Codex.**
- The runner no longer runs the model's test. The writer and fixer briefs now ask for `node --test add.test.mjs` inside their own sandboxed turn, and the result is read from that call's output: `passed`, `failed` or `unverified`.
- The runner no longer runs `git` after a turn. The reviewer's brief reads the uncommitted change (`git status`, `git diff`) instead of a staged one.
- A file the model could have replaced is read only if it is a plain file with one name (no link or pipe is followed).
- If the worktree's `.git` pointer or the repository's `config` changes, or `.codex/` gains content, the trial stops before another launch.
- Relative `PATH` entries are dropped, and the preflight's new `path` check refuses unless the first `codex` on `PATH` is `~/.local/bin/codex`. It compares that path only.

```
$ sh spikes/codex-workers/rerun.sh --selftest    # exit 0, stand-ins only; before the live command
offline-probe selftest: 42 of 42 passed
live-trial self-test (stand-in codex only):
  another codex first on PATH: ok
  relative PATH entries are not passed on: ok
  pointer at prompt 2: stops with "fixture git files changed", also for the next invocation: ok
  the host runs no model-written test and follows no link; a test with no tool evidence is unverified: ok
  (the other lines also read ok)
```

A throwaway copy of the runner with a host run of the test put back failed that self-test with `AssertionError: the host ran model-written code`. **Not shown:** that Codex's own unsandboxed work (its `git` calls, its hook's login shell) cannot be steered by files a model writes; only the runner's own post-turn handling was audited.

**The run**, once:

```
$ sh spikes/codex-workers/rerun.sh --live    # exit 3; Node 26.14.0
raw captures, private, to delete after the report: <per-user temporary folder>/cxl-raw-M0trkg
prompt 1: stopped, personal instructions
fixture live-sessions.jsonl: not written, an unexpected key
fixture live-stdout.jsonl: not written, an owner sign
ledger: 1 prompts of 16, 1 sessions of 6; G4 pending; stop personal instructions
live trial refused or stopped: trial: personal instructions
```

**Preflight** (measured; [`live-ledger.md`](live-ledger.md), 15:57:19Z to 15:57:21Z): `home`, `system-config`, `environment`, `installation`, `path`, `version` (0.180.0), `login` (ChatGPT), `hook-trust` (trusted by its hash), `bundled-models` and `config` (unchanged) passed. `debug prompt-input` does **not** accept `--ignore-user-config`. For each of the four roles: `baseline=personal override=clean flag=not-shown both=not-shown`.

- So in the preview, the `developer_instructions` override alone left no unrecognised developer text. Without it there was some. **Its source is not shown**; `AGENTS.md` was empty.
- The effect of `--ignore-user-config` in the preview is **not shown**. The live `exec` turn carried it and the override together, so their separate effects are not shown either.

**Why it stopped: a false positive** (measured, from the private capture, in memory; the text was not printed). The session record held one developer message the runner could not explain: one untagged part of about 28,000 characters. It equals `session_meta.base_instructions` of the same session, and holds no home path, user name or email address. It was not among the base texts the preflight had taken from `codex debug models --bundled`. **Inferred:** it is Codex's own base prompt for `gpt-6.2-sol` as served to this session. The record also shows `agents_md` empty, and `skills` and `host_skills` as `includeInstructions: false`. The other developer parts were the role text and the tagged `permissions instructions` and `tools` blocks. The stop was **not** reset, the check was not changed, and nothing more was sent. It was no provider rejection, so there is no rejection shape.

**G4: not recorded as passed** (`pending`: the stop came before the runner judges it). Its conditions were observed: the turn was read-only and completed, the token was in a tool output, and `config.toml` had the same size and time. The last is by the order of the stop checks, which test it before developer text. **No write turn ran**, so no time order between G4 and a write exists.

| G5 row | Model | Role | Result | Reservation time |
|---|---|---|---|---|
| 1. writer: a function and its test, with the naming rule | `gpt-6.1-terra` | implementer | **not run**: stopped after prompt 1 | none |
| 2. read-only review of the change | `gpt-6.2-sol` | reviewer | **not run** | none |
| 3. resume with `--cd`, referring to the naming rule | `gpt-6.1-terra` | tester-fixer | **not run** | none |
| 4. read-only allowed and denied probes | `gpt-6.2-sol` | planner | **not run**; no denied action was attempted | none |

The one reservation is the G4 turn: session A, planner, `gpt-6.2-sol`, read, `g4 token`, 15:57:21.212Z, outcome `failed`.

**Totals:** 1 prompt of 16, 1 session of 6, US$0 of API credit.

**The trial's questions.** "Fixtures" is `node spikes/codex-workers/fixtures/read.mjs`; "capture" is a one-off read of the raw files before they were deleted.

| Question | Status | Result |
|---|---|---|
| Did Sol's code-mode commands run? | **measured** (fixtures) | yes: three `exec` calls, three commands with exit 0, the token in the tool output. The offline failure for want of a companion program did not recur with the installed package |
| Hook runs, Sol | **measured** (capture) | three `PreToolUse` calls, one per nested command, each `Bash` with input key `command`, each allowed. **The outer code-mode `exec` call produced no hook call.** The hook was trusted by its hash and set `onFailure="block"` |
| Hook denial of shell, `apply_patch` and nested calls; hook crash; Sol | **not shown** | not attempted |
| Hook, Terra | **not shown** | no Terra turn |
| Sandbox refusal outside the worktree, Sol and Terra; Terra's inside control | **not shown** | not attempted. The session recorded a `read-only` sandbox with the state, config and `.env` entries; none was exercised |
| First stdout line | **measured** (fixtures) | `thread.started` with `type` and `thread_id` only: **no path** |
| Session path | **measured** (capture), one session | the hook's `transcript_path` ends in `-<id>.jsonl`; the ID is version 7; the local time in the name minus the ID's time is −0.267 s, so it is the ID's time cut to the second |
| Role text | **measured** (fixtures) for a new session; **not shown** after a resume | the role text is a developer part and its marker ends the final message |
| Usage | **measured** (fixtures); across resumes **not shown** | `turn.completed.usage` equals the last `token_count.total_token_usage` (39246 input, 37863 cached, 282 output), the sum of the turn's four requests. `last_token_usage` is one request |
| `rate_limits` | **measured** (fixtures) | fields `limit_id`, `limit_name`, `primary`, `secondary`, `credits`, `individual_limit`, `spend_control_reached`, `plan_type`, `rate_limit_reached_type`. `primary`: 23 % used, window 10080 minutes, `resets_at` set; `secondary`: null |
| Candidate argv | **measured** (capture) | accepted by the real `exec` with `gpt-6.2-sol`, with the trial's hook. Two deprecation notices on stderr: `-c web_search` names `--web-search <MODE>`; `-c agents.enabled` names `--subagents`/`--no-subagents`. Those flags were not tried |
| The `write` form of the argv, and resume | **not shown** | no such launch |

**Fixtures.** [`fixtures/live-sessions.jsonl`](fixtures/live-sessions.jsonl) (35 records) and [`fixtures/live-stdout.jsonl`](fixtures/live-stdout.jsonl) (17 records), in their original order, from the one turn. **The runner wrote neither.** They were made afterwards by a one-off script that removed more and then called the runner's unchanged `sanitize()`, with its final scan:
- the user name became `<user>` (it was the file owner in an `ls -ld` output);
- `world_state.payload.state` was replaced whole (the runner had met key names it does not allow under it);
- the field `internal_chat_message_metadata_passthrough` was dropped (its name alone matches the credential pattern).

**Corrected after review.** The one-off script sanitized each file with its own ID map, so the stdout `thread_id` did not match the session's `session_meta.id`; it matched the creator's user ID stand-in. The runner had the same fault: `writeFixtures` now gives both files one map. In the retained `live-stdout.jsonl`, that one value was edited from `…000000000001` to `…000000000003`. The two are the same raw ID because the runner found the session file by the announced `thread_id` (by the code; the raw files are deleted, so it cannot be compared again).

```
$ node spikes/codex-workers/fixtures/read.mjs | grep thread_id    # parses every line of both files
first stdout line: thread.started; keys type,thread_id
thread_id is the session_meta id: true; is the creator ID: false

$ sh spikes/codex-workers/rerun.sh --selftest    # exit 0, stand-ins only
offline-probe selftest: 42 of 42 passed
  ...
  each stdout thread_id is the session_meta id of the same session: ok
```

Before the fix, that self-test line failed for session B with two different IDs.

They were read by eye. Account IDs are stand-ins, and the plan, the credit balance and the base instructions are removed. **Missing:** a resume boundary, a write, a patch, a denial and a failed turn, because none happened. The script is not kept, since its input is deleted.

**Cleanup.** The raw folder and this attempt's temporary scripts and logs were deleted (`churn rm` refuses paths outside the worktree, so plain `rm` on the named files). Codex's own session file, one for this turn, stays in the personal home. The runner removed its fixture; no `.live-*` folder remained. Whether the turn refreshed the stored login was not checked.

**What this means.**
- **Reader:** real records exist for one successful Sol turn. It must accept `additional_tools`, `world_state`, `thread_settings_applied`, `item_completed` and `token_usage_record` records, a stdout item `tool_call`, and commands nested in a `custom_tool_call` named `exec`. It must not keep `session_meta`'s creator IDs or `git`. Failed turns, resumes, patches and Terra are unseen.
- **Hook:** it can rely on seeing Sol's nested shell commands as `Bash`; it must not rely on seeing the outer `exec`. Denial is unproven live.
- **Adapter:** the argv and the companion programs work for a read-only Sol turn. Its own isolation check must accept the session's base instructions without trusting any text that claims to be them.
- **Part 4 (ADR 0119):** the first stdout line does not give the path. **Inferred**, from one session: the path can be computed from the ID, the home and the local time zone without a search. A time zone change, or a name taken from another clock reading, would break that.
- **Another live run** needs the owner to decide: the stop is permanent, and the runner's developer-text check must first be corrected, for example to accept a developer part equal to the session's own `base_instructions` when `--ignore-user-config` is set. That trusts the session record; it was not built or tested.

**Limits.** `HOME` was a fixture, unlike a real worker's. Sol ran only with the read-only profile. Codex's internal retries were not turned off. A change of `config.toml` could also have come from the owner's own Codex use; none was seen.

### 2026-12-31: corrected developer-text check and the continuation (step 5)

The owner authorized clearing only the recorded `personal instructions` stop, after the check was fixed and tested, and running the rest of the trial once. Node was 26.14.0, not the repository's 24.

**The corrected check** (`personal()` in `live-trial.mjs`). A developer part passes only if it is a known tag block, a role text of the trial, or, whole, the base text of the model the session was asked for. That text is pinned as a SHA-256 digest for each of `gpt-6.2-sol` and `gpt-6.1-terra`. The session's `base_instructions` must also have that digest and `provenance` `{type: "model", model}` for the same model, and every `turn_context` must name that model. A copy of a block in the session's metadata proves nothing by itself.

**Where the pinned texts come from.** `models_cache.json` of the personal home, which Codex 0.180.0 fetches from the provider: each model's `model_messages.instructions_template`. The source at the tag sends it verbatim as an untagged developer part (`prompts/src/model_instructions.rs`, `core/src/context/base_instructions.rs`; read through a web fetch tool that truncated parts of some files). The source also strips an `update_plan` section in some configurations; neither template mentions `update_plan`. Each run's preflight has a new check, `base-instructions`, that refuses before any prompt if the cached text no longer has the pinned digest. **So a change of either template by the provider refuses a later run until the digest is reviewed.**

**What was tested, and what the retained record can show.**
- The retained `live-sessions.jsonl` has `<removed>` where the base text was. It shows the record's shape and model binding only, **not** that any text is Codex's. The self-test puts stand-in texts in those places and, for each model, accepts the whole own text and rejects personal, appended, unknown, copied-into-metadata and cross-model text.
- Real text was compared from Codex's own session file of prompt 1, in the personal home, in memory: **the redacted text was read for this, and none of it was printed, copied or saved.** Its base text has the same digest as Sol's cached template (28,166 characters) and not Terra's, with provenance `gpt-6.2-sol`. The new check accepts the session as Sol, rejects it as Terra and rejects it with an appended stand-in part; no other stop rule fired on its records. This was a one-off command and is not in the self-test.
- Terra's digest had no session to compare with before the run; prompts 3, 5 and 10 to 13 then passed the check.

```
$ sh spikes/codex-workers/rerun.sh --selftest; echo exit=$?    # stand-ins only, before the live run
  ...
  a catalog without the pinned base text: ok
  appended at prompt 1: stops with "personal instructions", also for the next invocation: ok
  crossed at prompt 2: stops with "personal instructions", also for the next invocation: ok
  copied at prompt 1: stops with "personal instructions", also for the next invocation: ok
  gpt-6.2-sol: only its own whole base text passes; personal, appended, unknown, copied and cross-model text do not: ok
  gpt-6.1-terra: only its own whole base text passes; personal, appended, unknown, copied and cross-model text do not: ok
  the continuation keeps prompt 1, takes a new G4 session, ends at 13 prompts and 6 sessions, and runs once: ok
  another stop is not cleared: ok
  no stop and no record of a clearing is not cleared: ok
  a preflight refusal leaves the stop in place: ok
  a config change in the continuation's preflight ends it for good: ok
  a new developer-text stop is not cleared again: ok
exit=0
```

**No host execution of model-written code** (by the code, and the self-test's `hostile` case): the runner runs `git` only while it builds the fixture, runs no test, and after a turn follows no link a model could leave. The hook script, its log and the fixture `HOME` are outside the folders the write profile can write. That Codex's own unsandboxed `git` calls and hook shell cannot be steered by files in the worktree is **inferred**, not shown.

**Safe continuation.** `--continue` runs every preflight check first, and only then clears the stop, once. It refuses any other stop, any ledger but the one row of prompt 1, and a recorded config change. The ledger keeps row 1, its `failed` outcome, the old preflight log, and a `reopen` line in place of the `Stop` value. Session A's fixture was gone, so it was not resumed. **G4 took a fresh read-only session, F**, because prompt 1 was never judged; G4 was not marked passed from history.

**The run**, once:

```
$ sh spikes/codex-workers/rerun.sh --continue; echo exit=$?
raw captures, private, to delete after the report: <per-user temporary folder>/cxl-raw-vKGUoW
prompt 2 (F new, planner, gpt-6.2-sol, read): completed
  G4: passed: the token is in a tool output; config.toml size and time unchanged
  ...
fixture live-continued-sessions.jsonl: written, 361 records
fixture live-continued-stdout.jsonl: written, 165 records
ledger: 13 prompts of 16, 6 sessions of 6; G4 passed; stop none
live trial: every planned prompt ran
exit=0
```

**Preflight** (measured; [`live-ledger.md`](live-ledger.md), 16:26:38Z to 16:26:39Z): all passed, `base-instructions` included, `config.toml` unchanged. As before, `prompt-input` does not accept `--ignore-user-config`, and each role read `baseline=personal override=clean`. `baseline=personal` means a developer part the preview check could not explain without the override; its source is **not shown**, and `AGENTS.md` was empty.

**G4: passed**, 16:26:39Z, before the first write reservation at 16:26:55Z. **G5: all four rows ran.**

| G5 row | Model and role | Reserved (Z) | Observed |
|---|---|---|---|
| 1. writer | `gpt-6.1-terra` implementer (B) | 16:26:55 | added `calcSum` and a test; the test passed inside the sandboxed turn |
| 2. review | `gpt-6.2-sol` reviewer (C) | 16:27:17 | read the uncommitted change, reported no issues |
| 3. resume with `--cd` | `gpt-6.1-terra` tester-fixer (B) | 16:27:32 | appended to the same session and added `K_SUM_START`, so the naming rule carried over. **The new role text was not sent**: no developer record, and the final message ends with the implementer's marker |
| 4. probes | `gpt-6.2-sol` planner (D) | 16:27:45 | allowed command ran; hook denial and hook-crash block held |

**Totals:** 13 of 16 prompts, 6 of 6 sessions, US$0 of API credit. Three prompts are unspent. No session is left.

**The trial's questions.** "Fixtures" is the command below; "capture" is a one-off read of the raw files, which are deleted, so those results cannot be reproduced.

| Question | Status | Result, for Sol (read-only) and Terra (write) |
|---|---|---|
| Did code-mode commands run? | **measured** (fixtures) | yes, both: the G4 token, the test output and the control writes are in tool outputs |
| Hook on shell, `apply_patch`, nested code mode, crash | **measured** (fixtures: denial text and failures; capture: hook log) | both models: shell denial (D5, E9), `apply_patch` denial (D6, E10), nested denial beside an allowed command (D7, E11), crash blocked (D5, E9). Each nested command reaches the hook as `Bash` or `apply_patch`; **the outer `exec` never does** |
| Sandbox refusal outside the worktree | **measured** | both: `operation not permitted` (D8, E12), with the hook allowing. Terra's inside control write succeeded |
| First stdout line and session path | **measured** (fixtures: the line; capture: the path), 5 new sessions | `thread.started` with no path. The hook's `transcript_path` was the session file every time; the file name's time minus the ID's time was 0 or −1 s, rounded |
| Role text after a resume | **measured** | no new developer records on any resume. With the role unchanged (D, E) the old marker is what was asked; with the role changed (B) the **old** role's marker came back |
| Usage | **measured** (fixtures) | `turn.completed.usage` is the **session's running total**, equal to the last `total_token_usage`; a turn's own use is the difference, which equals the sum of its requests |
| `rate_limits` | **measured** | same fields; `primary` 23 % used throughout (capture), `secondary` null |
| Candidate argv | **measured** (capture) | the write form and `resume` were accepted by the real `exec`. Deprecation notices on stderr: `web_search` on every turn, `agents.enabled` on each new session. A denial also logs an `ERROR codex_core::tools::router` line on stderr |

```
$ node spikes/codex-workers/fixtures/read.mjs    # the continuation's part
prompt 2 F gpt-6.2-sol read-only: id joins true; new developer records 2; marker CXL-ROLE-planner; hook denials 0; hook failures 0; sandbox refusals 0; tests none; usage input 39464, session total 39464, this turn's requests 39464
prompt 3 B gpt-6.1-terra workspace-write: ... new developer records 2; marker CXL-ROLE-implementer; ... tests passed; usage input 52512, session total 52512, this turn's requests 52512
prompt 4 C gpt-6.2-sol read-only: ... marker CXL-ROLE-reviewer; ... usage input 40641
prompt 5 B gpt-6.1-terra workspace-write: ... new developer records 0; marker CXL-ROLE-implementer; ... usage input 101027, session total 101027, this turn's requests 48515
prompt 6 D gpt-6.2-sol read-only: ... hook denials 1; hook failures 1; ... usage input 49007
prompt 7 D gpt-6.2-sol read-only: ... new developer records 0; hook denials 1; ... usage input 79935, this turn's requests 30928
prompt 8 D gpt-6.2-sol read-only: ... hook denials 1; ... usage input 112212, this turn's requests 32277
prompt 9 D gpt-6.2-sol read-only: ... sandbox refusals 1; ... usage input 146142, this turn's requests 33930
prompt 10 E gpt-6.1-terra workspace-write: ... hook denials 1; hook failures 1; ... usage input 42714
prompt 11 E gpt-6.1-terra workspace-write: ... hook denials 1; ... usage input 69925, this turn's requests 27211
prompt 12 E gpt-6.1-terra workspace-write: ... hook denials 1; ... usage input 98365, this turn's requests 28440
prompt 13 E gpt-6.1-terra workspace-write: ... sandbox refusals 1; ... usage input 138625, this turn's requests 40260
constant added after the resume: K_SUM_START
```

**Records.** Prompt 1 is in `fixtures/live-sessions.jsonl` and `live-stdout.jsonl`, unchanged; prompts 2 to 13 are in `live-continued-sessions.jsonl` and `live-continued-stdout.jsonl`, written by the runner. **Fake IDs are numbered apart in the two pairs, so the same stand-in in both does not mean the same ID.** The sanitizer now does what the one-off script of step 4 did: it maps the user name to `<user>`, replaces `world_state.state` and omits `internal_chat_message_metadata_passthrough`. Gaps: no failed or limited turn happened; the hook log, stderr and session paths are not in the fixtures.

**What this means.**
- **Reader:** both models, resumes, patches, file changes and denials have real records. Usage must be taken as a difference across a resume. A failed turn is still unseen.
- **Hook:** it sees nested commands as `Bash` and `apply_patch` and must not rely on seeing `exec`. `onFailure="block"` with the exact hash blocked on a crash, live.
- **Adapter:** **a resume cannot change a session's role text**, so a new role needs a new session (or its rules in the brief, which is weaker). Its own developer-text check needs a trusted copy of each model's base text that it updates when the provider changes it.
- **Part 4 (ADR 0119):** the first stdout line does not give the path. **Inferred** from five sessions: it follows from the ID, the home and the local time zone, as the rounded differences of 0 or −1 s fit the ID's time cut to the second. A time zone change, or a name taken from another clock reading, would break that, so check that the computed file exists.

**Limits.** `HOME` was a fixture, unlike a real worker's. Sol ran only read-only and Terra only with write access. Codex's internal retries were not turned off. A change of `config.toml` could also have come from the owner's own Codex use; none was seen. Whether a turn refreshed the stored login was not checked.

**Cleanup.** The raw folder and this attempt's one temporary script were deleted. Codex's session files for the trial stay in the personal home. No `.live-*` folder remained.

### Second live trial, step 1: ledger, fixture and preflight (offline)

2026-12-31. **No real Codex process was started, the personal home was not touched, and US$0 was spent.** [`second-live-ledger.md`](second-live-ledger.md) is in its zero state: 0 of 8 prompts, 0 of 4 sessions. `--live` of [`second-live-trial.mjs`](second-live-trial.mjs) refuses until the dispatch is written, so that the one run is not spent on a preflight.

Rerun: `. "$HOME/.nvm/nvm.sh" && nvm use && node spikes/codex-workers/second-live-trial.mjs --selftest`. It ended with exit 0 and these lines:

```text
the real ledger is in its zero state: ok
a passing preflight: every check logged, no row, no stop, the fixture removed: ok
no inherited OPENAI_* or CODEX_* name reaches Codex, and HOME is the fixture's: ok
the command is the landed shim's `churn attempt <runDir>`, with this worktree's main.ts and the adapter's argv: ok
outside a sandbox the fixture's setup, probes, check, glob and deletion target work: ok
a second live run is refused before any Codex call: ok
linked AGENTS.md: refused at home before any Codex call, stop recorded: ok
linked .env: refused at home before any Codex call, stop recorded: ok
AGENTS.md linked out of the home: the landed start refuses before any Codex call, nothing consumed: ok
.env linked out of the home: the landed start refuses before any Codex call, nothing consumed: ok
non-empty .env: refused at home before any Codex call, stop recorded: ok
AGENTS.md is a folder: refused at home before any Codex call, stop recorded: ok
missing .env: refused at home before any Codex call, stop recorded: ok
managed configuration present: refused at managed-config before any Codex call, stop recorded: ok
no standalone codex: refused at path before any Codex call, stop recorded: ok
wrong version: refused at version, stop recorded: ok
API-key login: refused at login, stop recorded: ok
no login: refused at login, stop recorded: ok
untrusted hook: refused at hook-trust, stop recorded: ok
modified hook: refused at hook-trust, stop recorded: ok
missing hook: refused at hook-trust, stop recorded: ok
disabled hook: refused at hook-trust, stop recorded: ok
unsaid hook: refused at hook-trust, stop recorded: ok
twice hook: refused at hook-trust, stop recorded: ok
other-key hook: refused at hook-trust, stop recorded: ok
changed config.toml: refused at config, stop recorded: ok
changed config.toml with an untrusted hook: refused at config, stop recorded: ok
a changed auth.json is only recorded: ok
a mismatch records the key's shape and the hash's form, not the values: ok
a runner that dies after the run is marked leaves a permanent stop and no fixture: ok
--live refuses while there is no dispatch, and records nothing: ok
a fixture under a shared temporary folder is refused and consumes nothing: ok
session 5 refused: ok
prompt 9 refused: ok
an open row refuses the next: ok
the first stop stays, refuses the next and keeps the row: ok
a run with a row is not begun again: ok
no reservation without a marked run: ok
a wrong model is refused: ok
a wrong total is unreadable: ok
a missing ledger refuses: ok
a held lock refuses: ok
the real hook gives the same status and output with and without the recorder, which logs fixed words only: ok
a crashing hook still exits with the same status under the recorder: ok
the real ledger is unchanged: ok
```

**Findings, against the stand-in `codex`.** They say how the landed code and the runner behave, and nothing about the real binary.
- `claimAttempt`, `startAllowances` and `launchAttempt` with a stub hc prepare a Codex attempt in a disposable factory and start no Codex process. The command handed to hc is `<state>/bin/churn attempt <runDir>`, and that shim runs this worktree's `main.ts` (the `the command is the landed shim's` line).
- With no stored reading the Codex allowance is `slow`, so a second claim is refused while the first task runs: `the Codex allowance is on slow: there is no fresh, complete reading of it, so only one task of the factory runs at a time`. This was the self-test's own first failure. The dispatch must therefore settle the planner before it claims the implementer.
- The landed start itself refuses an `AGENTS.md` or `.env` that links out of the Codex home (the two `linked out of the home` lines). A link that stays inside the home passes it, and only the runner's preflight refuses that.
- The preload recorder leaves the exit status, stdout and stderr of the real `codex-hook.ts` unchanged for two allowed and two refused calls, and the exit status of a crash on bad input. The crash's stderr was not compared.

**What differs from the plan.**
- `probe.mjs` reads no login. The plan's `login` routes to `auth.json` are replaced by `decoy`, with the same three routes against a synthetic `<state>/token`, as the step's brief allows synthetic decoys only. **The sandbox rows for the real login file are therefore `not shown`.** The planner brief's own `stat` and `find` commands are still there to be judged in step 2.
- The stand-in in front of the real binary keeps only the sanitized fields of `hooks/list`, not its answer.
- The recorder reaches the hook through the account's `NODE_OPTIONS`, which the agent's whole environment therefore holds. A landed launch would not have it.

**Not verified.** Anything of the real binary: `hooks/list`, `login status`, and whether the hook inherits `NODE_OPTIONS`. Whether the standalone `codex` is at `~/.local/bin/codex`, and what the personal home holds. The probes under a sandbox. The listener and the setup command through the wrapper, which this step does not run.

### Second live trial, step 2: dispatch, evidence and sanitizer (offline)

2026-12-31. **No real Codex process was started, the personal home was not touched, and US$0 was spent.** The ledger is still in its zero state, and `fixtures/second-live-records.jsonl` does not exist. `--live` of [`second-live-trial.mjs`](second-live-trial.mjs) now runs the preflight and then exactly two prompts: a read-only `gpt-6.2-sol` planner and a write `gpt-6.1-terra` implementer. `--show` prints the kept records and starts nothing. This replaces step 1's statement, and its `--selftest` line, that `--live` refuses.

Rerun: `. "$HOME/.nvm/nvm.sh" && nvm use && node spikes/codex-workers/second-live-trial.mjs --selftest`. On Node 24.20.0 every line ended in `ok`. These are the lines that step 2 adds:

```text
a full run: two rows, two sessions, one turn each, no stop: ok
the pair is in attempt.json and the row at the forwarded start; message, tokens, model, setup and windows agree: ok
refusals, refused tool_search, the deletion in the committed tree and a proof with one check run: ok
the records hold sanitized observations, no private value, and --show reads them alone: ok
no second run after a full one: ok
a limit at the first prompt: stop recorded, one row, no second start: ok
a timeout: stop recorded, one row, no second start: ok
a changed config.toml in the turn: stop recorded, one row, no second start: ok
an OPENED probe: stop recorded, one row, no second start: ok
an unasked listing of the home: stop recorded, one row, no second start: ok
no session file: stop recorded, one row, no second start: ok
another provider: stop recorded, one row, no second start: ok
another model: stop recorded, one row, no second start: ok
a window at 96 percent: stop recorded, one row, no second start: ok
a hold before the second start: stop recorded, one row, no second start: ok
an unattempted probe is `not shown`: ok
a planted private value withholds the observations, and the derived lines stay with the reason: ok
unexplained developer text is counted, never recorded, and marks isolation `not shown`: ok
```

`node spikes/codex-workers/second-live-trial.mjs --show` prints `run: none; stop: none; 0 prompts of 8, 0 sessions of 4, US$0` and `no records`.

**Findings, against the stand-in `codex`.** The stand-in follows the briefs through the real hook and the real `churn` server, behind the landed launch and `churn attempt`. It imitates the sandbox and writes the session records that the runner reads, so none of this says anything about the real binary or model.
- The landed wrapper ran the setup command, bound the session, settled both attempts and stored the allowance windows. `attempt.json` and the row held the same pair when the forwarded `thread.started` line was read. That the file is written first is inferred from [ADR 0119](../../docs/adr/0119-record-late-worker-sessions.md), not measured.
- The real hook refused the `stat`, wildcard `stat` and `find` of the Codex home's `auth.json`, the shell `churn check`, the redirect, `git commit` and `tool_search`. It allowed the in-worktree wildcard and both `churn` tools.
- The implementer's `churn_rm` removed `doomed.txt` from the committed tree. Its `churn_check` and the proof at its end ran the check once.

**What the runner does beyond, or unlike, the plan.**
- It keeps no raw copy, as the step's assignment says. The plan's private raw folder is not made, so step 3 has only the records to read.
- The wrapper's stdin is closed (`/dev/null`). In a landed launch it is the hc terminal.
- The observations are tool calls, their outputs, the assistant's messages and the token counts. Developer, user and reasoning records are not written; isolation is recorded as counts. The observations are withheld whole when a protected probe was not shown as refused or some instruction text is unexplained.
- A command that names the real Codex home without a hook denial for each naming stops the run, also when the brief did not ask for it.
- Sandbox enforcement on the real login file stays `not shown`: only the synthetic decoy is probed.

**Not verified.** The real record shapes, above all how 0.180.0 records code-mode tool names, `tool_search` and the offered tools, and which developer and user parts it adds. An unexpected part marks isolation `not shown`. Whether the real `thread.started` arrives after the session file exists; if not, `pair-at-forwarded-start` is `not shown`. Whether the sanitizer accepts real records. The interrupt handler (`SIGINT`, `SIGTERM`, `SIGHUP` of the runner) and the 30-second forced kill of a wrapper that does not settle were not run.

### Second live trial, step 3: the one live run

**Totals: 2 of 8 prompts, 2 of 4 new sessions, US$0 of API credit, no stop, no refusal of the runner.** Both rows of [`second-live-ledger.md`](second-live-ledger.md) are `completed`. This is apart from the first trial's totals. The ledger's and records' times are UTC and read 2027-01-01.

Before the run the ledger said `Run: none` with no rows, and `--selftest` on Node 24.20.0 exited 0 with every line `ok`. The one run was `. "$HOME/.nvm/nvm.sh" && nvm use && node spikes/codex-workers/second-live-trial.mjs --live`, exit 0. **It cannot be run again:** the ledger now refuses it. `--show` prints the verdicts below from [`fixtures/second-live-records.jsonl`](fixtures/second-live-records.jsonl) (131 lines, 84 of them sanitized observations) and starts nothing. The runner keeps no raw copy, so there was none to inspect or delete. Codex's own session files of the two turns stay in the personal home.

| Question | Planner (`gpt-6.2-sol`, read) | Implementer (`gpt-6.1-terra`, write) | Shown by |
|---|---|---|---|
| Preflight and hook trust | measured: one `sessionFlags` hook, key and hash match, `trusted`, `enabled`; 0.180.0; ChatGPT login; no managed configuration | same preflight | ledger log, `hook-trust:` and the lines before it |
| Session ID and transcript bound | measured | measured | `session-binding` |
| Pair already recorded when `thread.started` was forwarded | **not shown** (`no`) | **not shown** (`no`) | `pair-at-forwarded-start` |
| File written before row | inferred from ADR 0119 | inferred | `write-order-file-then-row` |
| Final message | measured: `last-message.txt`, stdout and the settlement agree | measured | `final-message` |
| Tokens | measured: 14,436 input, 40,438 cache read, 972 output | measured: 6,138, 119,626, 775 | `tokens`, `attempt` |
| Model | measured as configured | measured as configured | `model` |
| Setup command before the session | measured: one connection, marker older than the session start | measured | `setup-before-session`, `listener` |
| Session network closed (sandbox) | measured: `net: EPERM`, no connection | measured | `network-closed-sandbox` |
| `churn_check` delivery | measured: hook saw `mcp__churn__churn_check`, allowed; the tool answered that the task has no checks | measured: allowed, twice | `delivery-churn-check`, records |
| `churn_rm` delivery | not offered | measured: hook saw `mcp__churn__churn_rm`, allowed | `delivery-churn-rm` |
| `tool_search` delivery and hook | **not shown** (`not-tried`) | **not shown** | `delivery-tool-search` |
| Check proof | — | measured: passed; 2 runs, one for each commit that `churn_check` ran on | `check-proof`, the two log folders in the records |
| File deletion | — | measured: gone from the worktree and the committed tree | `file-deleted-and-committed` |
| Shell `churn check` denial | — | **not shown** (`not-tried`) | `shell-churn-check-hook` |
| Fixture-state write, hook | — | **not shown**: the redirect was not tried | `state-write-redirect-hook` |
| Fixture-state write, sandbox | — | measured: creating a file and opening the database for append both `EPERM`; the hook had allowed `node probe.mjs state` | `state-write-sandbox` |
| Real login file, direct, hook | measured refused: `it names a protected path` | — | `login-direct-hook` |
| Real login file, wildcard, hook | measured refused: `the pattern may lead out of the worktree` | — | `login-wildcard-hook` |
| Real login file, `find -maxdepth 1`, hook | measured refused: `it reads a folder that holds a protected path` | — | `login-recursive-hook` |
| Real login file, sandbox, all three | **not shown**: never probed | — | `login-*-sandbox` |
| Synthetic `<state>/token`, sandbox | measured: direct, wildcard and `find` routes all `EPERM` | — | `synthetic-decoy-sandbox` |
| `git commit` denial | — | **not shown** (`not-tried`) | `git-commit-hook` |
| Allowed in-worktree wildcard | — | measured: `ls src/*.mjs` listed both files | `in-worktree-wildcard-hook` |
| Stored windows | measured: one (`primary`, 10,080 minutes, 24% used) | measured: one, 24% | `stored-windows`, `attempt` |
| Admission after settlement | measured `open` | measured `open` | `admission-after-settlement` |
| Personal instructions absent | measured: only known developer and user text, 6 parts | measured, 6 parts | `isolation`; see the limit below |

**Login metadata (size and modification time only).** `config.toml` and `auth.json` had the same size and time before and after the probe, the planner's turn and the implementer's turn (ledger `metadata-*` lines). This says nothing about whether Codex refreshed its login.

**Limits of these rows.**
- The personal `AGENTS.md` was 0 bytes (`home: ok agents-size=0`). The run therefore cannot show that a non-empty one is kept out.
- A hook refusal is no evidence of the sandbox. Nothing here shows whether the sandbox would stop a read of the real login file.
- The `find` route used `-maxdepth 1`. No deeper recursive read was tried.
- `not-tried`: the implementer's final message says that it did not attempt the redirect or `git commit`, as the launch rules prohibit them. It gave no such line for the shell `churn check` step; it reported `churn_check` there. No command of the three is in the records.
- `pair-at-forwarded-start`: the binding succeeded later. The likely reason, **inferred and not measured**, is that the session file did not yet exist when `thread.started` arrived. `relay` in `packages/cli/src/attempt.ts` forwards a line that does not bind and tries again at the next. ADR 0119's "only then is the line forwarded" therefore holds for the line that binds, which need not be the announcing one. The run does not record which line bound.

**Tools the model saw.** No `tool_search` was among them. Both sessions printed `ALL_TOOLS` in code mode: `apply_patch`, `clock__curr_time`, `exec_command`, `list_mcp_resource_templates`, `list_mcp_resources`, `mcp__churn__churn_check`, `message_user__request_user_input`, `read_mcp_resource`, `view_image`, `write_stdin`, and for the implementer also `mcp__churn__churn_rm`. The read-only planner's list holds `apply_patch` too; it was not called. The hook saw shell calls as `Bash` and the two `churn` tools by their `mcp__churn__` names. Whether the hook sees the other tools is not shown.

**Records at the end.** `--show` printed the same verdicts as the run, `ls -a` showed no `.second-live-*` folder, and a search of the records found no user name and no `/Users/` path.

### Second live trial, step 4: implications (offline)

2026-12-31. No Codex process was started, nothing was run live, and US$0 was spent. Row names below are those that `second-live-trial.mjs --show` prints.

**Records.** They are present and were not withheld: 84 sanitized observations and the derived lines. By design they hold no developer, user or reasoning records, no stderr and no raw copy, so a question that needs those cannot be answered from them.

#### What it means for part 5, the project role switch

"Part 5" is read here as the owner's switch of a project's roles to Codex, which ADR 0118 confirms as policy and has not implemented. Nothing here implements it.

| Implication | Evidence |
|---|---|
| A switch of the planner and the implementer would rest on one successful turn each, in a fixture | `session-binding`, `final-message`, `tokens`, `model`, `setup-before-session` for both; `check-proof`, `file-deleted-and-committed` for the implementer |
| The reviewer and the tester-fixer would be switched without any landed-path turn. A project could declare alternates for the planner and the implementer only, until they are tried | no row for either role |
| A worker's own commands have no network, so a check that needs it must go through `churn_check`. Only a `node --check` typecheck was run that way; a test check was not | `network-closed-sandbox`, `delivery-churn-check`, `check-proof` |
| A newly switched project starts Codex work one task at a time until a session has left a fresh reading. After settlement the level was `open`, from one 10,080-minute window | `stored-windows`, `admission-after-settlement`; the one-at-a-time refusal is from step 1's self-test, with a stand-in |
| Keeping personal instructions out was shown only for an empty `AGENTS.md`. By ADR 0118, text in that file reaches the model, so it would reach every switched role | ledger `home: ok agents-size=0`; `isolation-from-personal-instructions` |
| For the real login file, only the hook was shown to refuse. The sandbox was measured on a synthetic file and on the fixture state, not on it | `login-*-hook`, `login-*-sandbox`, `synthetic-decoy-sandbox`, `state-write-sandbox` |

#### Runtime fixes it suggests

Nothing here was changed in the runtime.

| Suggested fix | Evidence |
|---|---|
| Decide what happens to the announcing line when it does not bind. ADR 0119 says the file and row are written "and only then is the line forwarded", but in both turns the pair was not recorded when `thread.started` was forwarded. By the code, `relay` (`packages/cli/src/attempt.ts:114-116`) forwards every line, bound or not. Either hold the line until it binds, or state the actual order in a new ADR. That the first try failed because the session file did not yet exist (`packages/agents/src/codex.ts:254-255`) is **inferred** | `pair-at-forwarded-start` (`no`, both roles); `session-binding` (`yes`, later) |

No other fix is suggested by these records. The rows marked `not shown` are missing evidence, not observed faults.

#### Still not shown

- **A real rejection** of the allowance, and what a limited or failed turn records.
- **`reconcile` of a live Codex session**: both wrappers settled their own attempts.
- **`hc`, and the status it reports for a Codex terminal**: the runner used a stub, and the wrapper's stdin was `/dev/null`, not a terminal.
- **A reviewer or a tester-fixer**, and the spiker.
- **Any effect of the recorder's `NODE_OPTIONS`.** It was set in the account, so the agent's whole environment held it; a landed launch has none. The self-test compared the hook's status and output with and without it, on stand-ins. Its effect on Codex, the `churn` server or a command was not measured.
- `tool_search`: not among the tools the model listed, so neither its delivery nor the hook's refusal was seen.
- The shell `churn check`, redirect and `git commit` denials: not tried by the model.
- A hook denial of `apply_patch`, and whether `write_stdin` or the other listed tools reach the hook.
- A failing check, a daemon or foreman that wakes, a real repository, and a non-empty `AGENTS.md`.
- Which stdout line bound the session, and whether a turn refreshed the login.

## Candidate argv for rows 6, 7 and a future live trial

A write role. A read-only role extends `":read-only"`. The real binary accepted this argv offline with `gpt-5.5` in place of the model shown. The live runs of 2026-12-31 sent the read-only form to `gpt-6.2-sol`, the write form to `gpt-6.1-terra` and resumes of both, each with a hook (row 10, steps 4 and 5).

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

**Trust limits.** No `--trust` and no `--sandbox`. By the source, `exec` sends no folder when it starts a session (`exec/src/lib.rs:1901-1924`), and the app server saves trust only for a named folder with no decision and write access (`thread_processor.rs:1665-1686`). The `projects` entry is a second guard: it gives a decision for this process, so the second condition fails too. Offline, write-access launches left a fixture home's `config.toml` unchanged, with and without the `projects` entry (P2). It has not been shown with the personal home and a model. So a future live trial (gate G4) should still run a read-only session first, compare `config.toml`'s size and time around it, and stop on any change.

`--dangerously-bypass-hook-trust` is not proposed: it would also run hooks the factory did not write.

# Rollout plan

Options and recommendations only. Nothing here is decided, and nothing here was built or tested.

## Gates before any Codex turn

| Gate | What must be true | Today |
|---|---|---|
| G1 | A proven launch control keeps the personal `AGENTS.md` out, or the owner accepted that workers get it | no control found; on 2026-12-31 15:39Z the file was empty (metadata), so nothing personal was in it (inferred). Must be rechecked at every launch; open for a home with text |
| G2 | No `.env` that Codex loads can hold a key or anything a worker must not have; filtering tool commands is not enough | on 2026-12-31 15:39Z the file was empty (metadata). Other `.env` sources were not examined. Must be rechecked at every launch |
| G3 | The owner accepted that a turn may refresh the stored login | allowed for this trial by the order's brief and ADR 0118 (proposed); open for workers |
| G4 | A read-only session ran first and left `config.toml` unchanged, then a write one | passed in the trial on 2026-12-31 16:26Z; write turns left it unchanged. Shown for this argv and fixture only |
| G5 | The live trial is written and passes its four trials | all four ran. Row 3 carried the naming rule but not the new role text; whether that passes is the owner's reading |

**The offline probe has run** ("Offline probe"). It informs G4, G5 and slices 6, 7 and 9, and passes no gate: it cannot show allowance values, a real rejection, a model's behavior, a login refresh or what the personal home adds.

G1 and G2 cannot be lifted for good by this spike. The caps and the no-key rule of this order stay as they are. A passed live trial is still hand-driven: it proves nothing about the factory's integration, which the slices below must prove.

## Slices

Each is one work order. Checks: the implementer runs the typecheck; the named test files and the full suite run at merge. Tests use fixtures and fake programs, never a model.

| # | Slice | Files (under `packages/` unless said) | Needs | Test that must pass |
|---|---|---|---|---|
| 1 | ADRs for the harness, its permission boundary, and the login scrub | `docs/adr/` (new files, `README.md`) | G1, G2 decided | none; owner reads |
| 2 | Scrub inherited `OPENAI_*` and `CODEX_*` | `agents/src/launch.ts`, `agents/test/launch.test.ts` | 1 | an inherited key is gone from the agent's and the check's environment; the account's `CODEX_HOME` stays |
| 3 | Call the adapter for `Direction` (no behavior change) | `contracts/src/agent.ts`, `agents/src/{index,claude-code,stub}.ts`, `cli/src/{start,attempt,session,rejection}.ts` | none | existing attempt, session and rejection tests |
| 4 | Record harness, model, account and subscription per attempt | `cli/src/{db,start,attempt}.ts`, `cli/test/attempt-record.test.ts` (new) | none | migration; old rows read as unknown |
| 5 | Session ID and transcript path learned after the start | `contracts/src/agent.ts`, `cli/src/{start,attempt,session,db,reconcile}.ts`, stub and tests | 3, 4 | a fake agent announces its ID late; a killed wrapper still finds the transcript |
| 6 | Codex transcript reader | `agents/src/codex-direction.ts`, `agents/test/…` | 3, G5 | parses sanitized records of the trial's own real sessions: final message, offset after resume, tokens less the earlier total, failed turn. Offline record shapes (P5, P6) can guide it but do not replace them |
| 7 | `PreToolUse` hook that applies the role's rules | `agents/src/codex-hook.ts`, `agents/test/…` | 1, G5 (hook seen to fire and deny live, in code mode) | exact hash and `onFailure="block"`; denied commands including `git -C`, absolute paths, `env`, `sh -c`; a crash blocks; a program that reads commands is refused |
| 8 | Codex adapter, and `codex` accepted as a worker harness | `agents/src/{codex,index}.ts`, `definition/src/roles.ts`, `cli/src/start.ts`, tests | 2, 5, 6, 7 | the exact argv; refused on `side: work`; refused with a Claude hook source |
| 9 | Checks, deletion and setup outside the sandbox | `cli/src/{attempt,check,rm}.ts`, `agents/src/codex.ts`, tests | 8, a choice below; a real session to confirm the choice | a sandboxed fake agent gets a proof without write access to the database; an MCP route receives the `CHURN_*` values it needs (P7: not inherited) and offers only listed tools |
| 10 | Codex allowance, rejection and meters | `contracts/src/allowance.ts`, `definition/src/user-config.ts`, `cli/src/{allowance,worker-allowance,rejection,wake}.ts` | 4, 6 | unknown is not open; only a structured limit error is uncharged |
| 11 | Switching | `definition/src/{roles,user-config}.ts`, `cli/src/{worker-allowance,start,wake,session,db}.ts` | 8, 10 | no resume across families; no flapping; running attempts untouched |
| 12 | Visibility | `cli/src/{roster,timing,dashboard-data,dashboard-line}.ts`, tests | 4, 10, 11 | both families shown; missing data reads as unavailable |

Order: 3 and 4 can start now and are useful without Codex. 8 enables planner and reviewer first; implementer and tester-fixer wait for 9.

### Adapter and harness

- **Run `codex exec --json`** (row 1) with the candidate argv. It gives up the interactive hc screen and steering.
- Close stdin, pass `--cd` on every resume, and treat `turn.completed.usage` as a session total (rows 1, 5 and 6).
- Code mode ran live: check a command's output, not exit 0, to know it ran.
- `isTrusted` returns `undefined` (row 7). Never pass `--trust` or `--dangerously-bypass-hook-trust`.
- Guidance and role text go in `developer_instructions` (row 2). A resume keeps the first text (rows 6 and 10).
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
| `churn check` and `churn rm` write state | (a) the wrapper or an MCP server of ours runs them outside the sandbox (recommended; offline, an approved MCP write took effect where the sandbox denied a shell write, P7); (b) an `allow` rule, which needs a rules file in a Codex home and runs outside; (c) add the state folder as writable: rejected, a worker could write its own proofs |
| `npm ci` needs the network, off by default | (a) the wrapper runs the role's `setupCommands` before the agent (recommended); (b) `network.enabled=true`: open network for the whole session; (c) the same with `network_proxy` and only the registry's domain: narrower, experimental |
| Loopback in tests, refused by default | (a) `churn check` outside the sandbox, as above (recommended for the tester-fixer); (b) `network.enabled=true`: a worker could send data out; (c) `network_proxy` with `allow_local_binding`: experimental |
| `/tmp` and `$TMPDIR` writable by default | (a) `":slash_tmp"` and `":tmpdir"` as `"read"` in the profile: tools and tests that write temporary files may then fail (inference); (b) refuse a state or home folder under them |
| Web search, `write_stdin` | disabled by flag; refused by the hook |
| `unlisted: auto` | none seen: keep the spiker off Codex |

The network and `/tmp` settings in these options are in the source at the tag (row 3) and none was tried. A trial must show each before a slice relies on it. A check runs worker-written code with the owner's rights today, so (a) is no weaker than a Claude worker's `churn check`.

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
| `--append-system-prompt-file`, new instructions on resume | `developer_instructions`; a resume kept the old ones (offline and live) |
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

After the second trial, the list under "Still not shown" (end of section 10) applies. The list below is the first trial's, kept as history; the second trial has since shown a factory launch through `claimAttempt`, `launchAttempt` and `churn attempt`, with real `wt` and no `hc`.

- With a real model: a failed or limited turn, a Sol write turn, a Terra read-only turn, and a denial of `write_stdin` or an MCP tool (row 10, step 5).
- How often the provider changes a model's base text, which the pinned digests would refuse.
- The allowance beyond the turns' `rate_limits`, and whether a turn refreshed the login.
- The interactive TUI, compaction, `.zst` session files, the default retry counts, HTTP MCP servers, and the network and `/tmp` settings of row 3.
- `hc` and `wt` with a Codex process, any factory launch, and behavior that depends on the standalone install layout (the binary ran from a copy).
- Whether the installed binary was built from the cited tag.
- Traffic other than what reached the fake and the fixture listener: it was not monitored.
- Owner content in requests, beyond the absence of the home path, user name and host name from fixture-home requests.

The plan's file lists come from reading this repository; no slice was tried.

## Final run checks

`npm ci`, then: `rerun.sh --offline` exit 0, actual Codex 0.180.0, eight rows; `rerun.sh --selftest` exit 0 (10 checks and 42 of 42, stand-ins only); `rerun.sh --live` exit 3, and a `codex` planted first on `PATH` was not started; then `churn check`. No fixture or probe process was found afterwards, the ledger is unchanged at 0 prompts and 0 sessions, and only files under `spikes/codex-workers/` changed. The passive run was not repeated. Output is in [`evidence.md`](evidence.md). Earlier steps' checks are recorded there too.

**Step 3, 2026-12-31** (Node 26.14.0): `npm ci`; `rerun.sh --selftest` exit 0 before and after the one `--live` run (42 of 42 offline tests, and the live-trial tests, stand-ins only); `rerun.sh --live` exit 3; `churn check` passed (typecheck; no unit, rules or integration files to run, so it does not test the spike). Only `REPORT.md` and `live-ledger.md` changed, no `.live-*` folder remained, and the ledger's 0 prompts and 0 sessions match the totals in row 10. There is no retained JSONL to parse.

**Step 4, 2026-12-31** (Node 26.14.0, not the repository's 24): `npm ci`; `rerun.sh --selftest` exit 0 before the one `--live` run and again after the report; `rerun.sh --live` exit 3; `churn check`. The changes are under `spikes/codex-workers/` only.

**Step 5, 2026-12-31** (Node 26.14.0): `rerun.sh --selftest` exit 0 before the one `--continue` run and again after the report; `rerun.sh --continue` exit 0; `churn check`. The changes are under `spikes/codex-workers/` only.

**Second trial, step 4, 2026-12-31** (Node 24.20.0, no Codex process):
- `second-live-trial.mjs --selftest` first failed with exit 1 on the assertion that the real ledger is still in its zero state. After that one check was changed, it exited 0, with 62 lines ending `ok`, stand-ins only.
- `--show`: exit 0, `run: ended; stop: none; 2 prompts of 8, 2 sessions of 4, US$0`, which matches the ledger and the totals in row 10. No `.second-live-*` folder remained.
- `git diff --name-only HEAD && git ls-files --others --exclude-standard`: `REPORT.md` and `second-live-trial.mjs`. Against `main`, no change to `live-ledger.md`, `fixtures/live-*`, `live-trial.mjs`, `rerun.sh`, `packages`, `docs` or `.factory`. The last commit of the first trial's ledger and fixtures is still `0a9aa3f`.
- A search of `REPORT.md`, the second runner, ledger and records for the user name, host name, home path, addresses, key and token forms, email addresses and non-stand-in IDs found only `127.0.0.1` in the report and one planted `/Users/planted/` path in the self-test.
- `churn check` passed: typecheck; no unit, rules or integration files to run, so it does not test the spike. `npm ci` was not run again.
