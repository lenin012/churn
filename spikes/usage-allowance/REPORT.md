# Subscription allowance

Step 1 of 4: Claude Code 2.1.358 on a Max subscription, macOS, 2026-12-26. Codex is not covered yet.

## Recommendation

- **Primary:** `claude -p /usage --output-format stream-json --verbose`, run by the factory itself (not by a worker), reading `usage_report.rate_limits.limits` from the `assistant` event. Observed: all three meters, with used percentage and reset time, in 1.8 s, with 0 turns, 0 tokens and 0 USD.
- **Fallback:** the `rateLimits` records in a worker's own transcript. They say a window is exhausted and when it resets. They are not a meter: the records seen here are rejections.
- **Candidate, not verified live:** a `statusLine` command in the worker's settings. It is documented, but omits the model-scoped weekly meter, which was the fullest and only `is_active` meter in the probe.

## Rerun

```sh
spikes/usage-allowance/measure.sh                # passive: no model call, no launch of a session
spikes/usage-allowance/measure.sh --live-claude  # refuses now: the ledger records the order's Claude turn
```

The passive run prints the version, the help flags, the stats cache's field names and date, and the rate-limit records in the transcripts. It took 5.9 s in the first attempt. Its output when rerun in the second (the transcript counts grow with use):

```
version: "2.1.358 (Claude Code)"
flags: ["--print","--output-format","--include-hook-events","--include-partial-messages","--setting-sources","--settings","--safe-mode","--bare","--strict-mcp-config","--tools","--no-session-persistence","--max-budget-usd","--debug-file"]
usageSubcommand: false
statsCache: {"keys":["version","lastComputedDate","dailyActivity","dailyModelTokens","modelUsage","totalSessions","totalMessages","longestSession","firstSessionDate","hourCounts","totalSpeculationTimeSavedMs"],"lastComputedDate":"2026-04-15"}
userStatusLine: true
transcripts: {"files":1586,"hits":16,"latestByWindow":{"five_hour":{"at":"2026-11-27T19:50:21.614Z","status":"rejected","resetsAt":1795819200,"overageStatus":"rejected"}},"seconds":5.571}
```

## The live probe

One launch, from an empty temporary directory, with only `HOME`, `PATH`, `USER`, `LOGNAME`, `TERM` and `TMPDIR` in its environment. It was counted as the order's Claude turn, because no documentation read here says that `/usage` under `-p` is free. The command is in the ledger below.

Before the launch, the script found: `loggedIn true`, `authMethod claude.ai`, `apiProvider firstParty`, `subscriptionType max`, `apiKeySource absent`, no managed settings file, no `apiKeyHelper`, no `ANTHROPIC_*` or provider variable, and no refusals. The session then reported `apiKeySource: "none"`.

Output (`measure.sh --live-claude`, allowlisted fields only):

```
usageReportPresent: true
usageReport: {"limits":[
  {"kind":"session","group":"session","percent":17,"resets_at":"2026-12-27T00:10:00+00:00","severity":"normal","is_active":false},
  {"kind":"weekly_all","group":"weekly","percent":26,"resets_at":"2027-01-01T14:00:00+00:00","severity":"normal","is_active":false},
  {"kind":"weekly_scoped","group":"weekly","percent":30,"resets_at":"2027-01-01T14:00:00+00:00","model":"Fable","severity":"normal","is_active":true}],
  "extraUsageEnabled":false}
textRows: ["Current week (Fable): 30% used · resets Jan 1, 2027 at 9am (America/New_York)"]
eventTypes: ["system/init","assistant","result/success"]
result: {"is_error":false,"num_turns":0,"duration_ms":679,"duration_api_ms":0,"total_cost_usd":0,"input_tokens":0,"output_tokens":0,"modelsUsed":0}
process: {"exit":0,"timedOut":false,"seconds":1.814}
```

- **Used and remaining:** `percent` is the share used. Remaining is `100 - percent`, derived, not reported. No token or request count.
- **Windows:** `session` (the docs' five-hour window), `weekly_all`, and `weekly_scoped` for one model. Each has its own `resets_at`.
- **Scope:** the plan of the signed-in claude.ai login, plus the model label on the scoped row. No row names an account.
- **Stability:** the Agent SDK reference documents `usage_report` and calls its shape experimental. It says to classify rows on `kind`, never on a label. The text is weaker: only one of its rows passed the script's strict line filter (why the others did not was not checked).
- **Cost:** no model call was reported. Whether the allowance moved is unknown: there is one reading, and other sessions were using the same plan.
- **Limits from the docs:** the report needs a claude.ai credential with a known plan or the `user:profile` scope. A `claude setup-token` token does not qualify by default. The usage request can itself be rate limited; no polling interval was tested.
- **Not in the report's meters:** the `/usage` text also has a breakdown computed from this machine's session history, which the docs say excludes other devices and claude.ai. The script never prints it.

## Surfaces

"Docs" means `code.claude.com/docs/en/<page>` as read on 2026-12-26. A gap is unknown, not zero.

| Surface | Source and field | Observed | Used / remaining, reset | In a factory worker | Stability |
|---|---|---|---|---|---|
| `/usage` under `-p`, stream JSON | `usage_report.rate_limits.limits[]` | as above, 1.8 s, 0 USD | used %, reset, model scope | not needed: the factory runs it outside the worker | documented, experimental |
| `/usage` interactive | terminal screen | not run | docs: plan bars and resets | would need screen reading | docs `costs`, `commands` |
| Status line | stdin `rate_limits.five_hour` / `seven_day` `.used_percentage`, `.resets_at` | not run | docs: used %, epoch reset; no model-scoped row | see below | docs `statusline` |
| Stream JSON of a model turn | `rate_limit_event.rate_limit_info` | **no event** in the `/usage` run; no model turn was run | SDK docs: `status`, `utilization?`, `resetsAt?` | none: workers are interactive | docs `agent-sdk/typescript`: "when the session encounters a rate limit" |
| Headless `--output-format json` | result `usage`, `total_cost_usd` | not run separately; the stream's `result` showed 0 tokens | tokens of that run; no allowance field found in the docs | none: workers are interactive | documented |
| Hooks | `StopFailure` with `error: "rate_limit"`, `error_details` | not run | no percentage or reset field documented; signals a stop | a role hook, passed in the rendered settings | docs `hooks` |
| Response headers `anthropic-ratelimit-*` | HTTP headers | **not observed**; the CLI output had none | docs `api/rate-limits` (platform.claude.com) lists API per-minute limits; docs `errors` mentions `anthropic-ratelimit-unified-*` names | would need a proxy or debug logs; neither tested | the unified names are not in the header table |
| Transcripts, on rejection | `quotaLimits` and `apiErrorParams.rate_limit_info`: `status`, `rateLimitType`, `resetsAt`, `overageStatus` | latest `five_hour`, `rejected`, `resetsAt` 1795819200, record of 2026-11-27 | exhaustion and epoch reset only | already written at the attempt's `transcriptPath` | undocumented |
| Transcripts, every turn | `message.usage.service_tier`, `.speed` | present (field count only) | token usage, no allowance field seen | same | undocumented |
| `~/.claude/stats-cache.json` | `dailyModelTokens`, `modelUsage` | `lastComputedDate` 2026-04-15: stale | local token activity, no limit or reset | none | undocumented |
| `~/.claude.json` | `cachedExtraUsageDisabledReason` | key present; no cached meter found among top-level usage-like keys | none | none | undocumented |
| `claude auth status --json` | `subscriptionType`, `authMethod` | `max`, `claude.ai` | plan only | factory can run it | has `--json` |
| `claude usage` / `claude status` subcommand | `claude --help` | **absent** | | | |
| OpenTelemetry | docs `monitoring-usage` | not run; a search for `rate_limit`, `quota`, `utilization` found no allowance metric | | | |

Transcript command: `measure.sh` (passive). It scanned 1583 transcript files in 5.5 s and printed only these fields. A first, throwaway field-name scan also saw `error.rateLimits`, with no leaf field printed.

## What a worker gets

`packages/agents/src/claude-code.ts` starts an interactive `claude` with `--setting-sources ""`, a rendered `--settings` file (permissions, `env`, the role's `hooks`, no `statusLine`), `--mcp-config` and `--strict-mcp-config`. An account may set `CLAUDE_CONFIG_DIR`.

- The owner's `~/.claude/settings.json` has a `statusLine`, and the owner's script reads `rate_limits`. Workers do not load user settings, so they do not get it.
- For the status line, the adapter would have to put a `statusLine` command in the rendered settings, and that command would have to write the two windows where the factory reads them. The docs say it needs workspace trust (which the adapter already checks with `isTrusted`), runs locally without tokens, and has `rate_limits` only after the first API response.
- For `/usage`, a worker needs nothing. The probe returned data with `--setting-sources ""`. For an account with its own `CLAUDE_CONFIG_DIR`, the factory would have to pass that variable; the script refuses it, so this is untested.

## Not verified

- The status line, `rate_limit_event`, `StopFailure` and response headers, live.
- `/usage` with a second account, with `CLAUDE_CONFIG_DIR`, with an expired login, at an exhausted window, or called repeatedly.
- Whether the percentages match claude.ai's usage page.
- Whether the launch wrote to Claude Code's own state. `--no-session-persistence` was set.

## Checks

- `sh -n` on the script and `node --check` on its embedded program: passed. The passive run made no model call. `--live-claude` was not run again: the ledger's `<!-- turn:claude -->` line makes the script refuse.
- First attempt: `sf check` **failed** in the typecheck with `TS2688: Cannot find type definition file for 'node'`, because the worktree had no `node_modules`.
- Second attempt: `npm ci --offline --ignore-scripts --no-audit --no-fund` added 21 cached packages and changed no tracked file. `npm run typecheck` then exited 0 in all seven workspaces. `sf check typecheck` was not used: it reads the run's database in the owner's state, which the brief forbids. No tests ran.
- `git status --porcelain -uall`: nothing outside this directory.

## Ledger

| Provider | Time | Command | Elapsed | Reported usage | Allowance change |
|---|---|---|---|---|---|
| claude | 2026-12-26T21:32:56.845Z | `claude -p /usage --model haiku --output-format stream-json --verbose --safe-mode --setting-sources "" --strict-mcp-config --tools "" --no-session-persistence` | launched | unknown | unknown | <!-- turn:claude -->
| claude | 2026-12-26T21:32:58.672Z | (same launch ended) | exit 0, 1.814 s | turns 0, in 0, out 0, cost 0 USD | unknown |
