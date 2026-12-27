# Subscription allowance

macOS, 2026-12-26. Step 1: Claude Code 2.1.358 on a Max subscription. Step 2: the Codex sign-in that the factory's pi 1.11.0 uses, plan `prolite`; Codex CLI 0.172.0 is signed in to a different account (`business`). Step 3: what happens at a limit mid-run, and what the factory records. Step 4: a proposed [design](#design).

## Comparison

| | Claude | Codex, as the factory signs in |
|---|---|---|
| Primary | `claude -p /usage`, stream JSON | pi's `after_provider_response` headers `x-codex-*`, on a model turn the factory already makes |
| Needs a model turn | no (0 tokens) | yes: no read without one was found |
| Works with the factory as configured | yes, run by the factory | **no**: needs `transport: "sse"` in the factory's pi settings and a handler in its extensions |
| Meters seen | session, weekly, weekly for one model | one weekly window (10080 min); a second window reported as empty |
| Used / reset | percent and ISO time | percent, epoch and seconds to reset |
| Stability | documented, experimental shape | event is documented in pi; header names are the provider's, undocumented |
| Fallback | rejection records in transcripts | usage-limit error text of a failed pi run (read in the source, not seen) |
| Probe | 1.8 s, 0 USD | 1.2 s, 99 in and 5 out tokens, not billed |
| Allowance moved by the probe | unknown | unknown: one reading |

## Claude: recommendation

- **Primary:** `claude -p /usage --output-format stream-json --verbose`, run by the factory itself (not by a worker), reading `usage_report.rate_limits.limits` from the `assistant` event. Observed: all three meters, with used percentage and reset time, in 1.8 s, with 0 turns, 0 tokens and 0 USD.
- **Fallback:** the `rateLimits` records in a worker's own transcript. They say a window is exhausted and when it resets. They are not a meter: the records seen here are rejections.
- **Candidate, not verified live:** a `statusLine` command in the worker's settings. It is documented, but omits the model-scoped weekly meter, which was the fullest and only `is_active` meter in the probe.

## Rerun

```sh
spikes/usage-allowance/measure.sh                # passive: no model call, no launch of a session
spikes/usage-allowance/measure.sh --limit-evidence  # passive: limit errors in existing records, field inventory, pi's retry rule
spikes/usage-allowance/measure.sh --codex-usage  # asks Codex CLI's app server for its limits; no model turn
spikes/usage-allowance/measure.sh --live-claude  # refuses now: the ledger records the order's Claude turn
spikes/usage-allowance/measure.sh --live-codex   # refuses now: the ledger records the order's Codex turn
```

The passive run also prints the Codex lines shown below. For Claude it prints the version, the help flags, the stats cache's field names and date, and the rate-limit records in the transcripts. It took 5.9 s in the first attempt. Its output when rerun in the second (the transcript counts grow with use):

```
version: "2.1.358 (Claude Code)"
flags: ["--print","--output-format","--include-hook-events","--include-partial-messages","--setting-sources","--settings","--safe-mode","--bare","--strict-mcp-config","--tools","--no-session-persistence","--max-budget-usd","--debug-file"]
usageSubcommand: false
statsCache: {"keys":["version","lastComputedDate","dailyActivity","dailyModelTokens","modelUsage","totalSessions","totalMessages","longestSession","firstSessionDate","hourCounts","totalSpeculationTimeSavedMs"],"lastComputedDate":"2026-04-15"}
userStatusLine: true
transcripts: {"files":1586,"hits":16,"latestByWindow":{"five_hour":{"at":"2026-11-27T19:50:21.614Z","status":"rejected","resetsAt":1795819200,"overageStatus":"rejected"}},"seconds":5.571}
```

## Claude: the live probe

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

## Claude: surfaces

"Docs" means `code.claude.com/docs/en/<page>` as read on 2026-12-26. A gap is unknown, not zero.

| Surface | Source and field | Observed | Used / remaining, reset | In a factory worker | Stability | Elapsed, allowance cost |
|---|---|---|---|---|---|---|
| `/usage` under `-p`, stream JSON | `usage_report.rate_limits.limits[]` | as above, 1.8 s, 0 USD | used %, reset, model scope | not needed: the factory runs it outside the worker | documented, experimental | 1.8 s; 0 tokens reported, change unknown |
| `/usage` interactive | terminal screen | not run | docs: plan bars and resets | would need screen reading | docs `costs`, `commands` | unknown; unknown |
| Status line | stdin `rate_limits.five_hour` / `seven_day` `.used_percentage`, `.resets_at` | not run | docs: used %, epoch reset; no model-scoped row | see below | docs `statusline` | unknown; docs: no tokens, change unknown |
| Stream JSON of a model turn | `rate_limit_event.rate_limit_info` | **no event** in the `/usage` run; no model turn was run | SDK docs: `status`, `utilization?`, `resetsAt?` | none: workers are interactive | docs `agent-sdk/typescript`: "when the session encounters a rate limit" | unknown; needs a model turn, cost unknown |
| Headless `--output-format json` | result `usage`, `total_cost_usd` | not run separately; the stream's `result` showed 0 tokens | tokens of that run; no allowance field found in the docs | none: workers are interactive | documented | unknown; a model turn, cost unknown |
| Hooks | `StopFailure` with `error: "rate_limit"`, `error_details` | not run | no percentage or reset field documented; signals a stop | a role hook, passed in the rendered settings | docs `hooks` | unknown; unknown |
| Response headers `anthropic-ratelimit-*` | HTTP headers | **not observed**; the CLI output had none | docs `api/rate-limits` (platform.claude.com) lists API per-minute limits; docs `errors` mentions `anthropic-ratelimit-unified-*` names | would need a proxy or debug logs; neither tested | the unified names are not in the header table | unknown; unknown |
| Transcripts, on rejection | `quotaLimits` and `apiErrorParams.rate_limit_info`: `status`, `rateLimitType`, `resetsAt`, `overageStatus` | latest `five_hour`, `rejected`, `resetsAt` 1795819200, record of 2026-11-27 | exhaustion and epoch reset only | already written at the attempt's `transcriptPath` | undocumented | 5.5 s scan of all transcripts; no model turn |
| Transcripts, every turn | `message.usage.service_tier`, `.speed` | present (field count only) | token usage, no allowance field seen | same | undocumented | not timed alone; no model turn |
| `~/.claude/stats-cache.json` | `dailyModelTokens`, `modelUsage` | `lastComputedDate` 2026-04-15: stale | local token activity, no limit or reset | none | undocumented | not timed; no model turn |
| `~/.claude.json` | `cachedExtraUsageDisabledReason` | key present; no cached meter found among top-level usage-like keys | none | none | undocumented | not timed; no model turn |
| `claude auth status --json` | `subscriptionType`, `authMethod` | `max`, `claude.ai` | plan only | factory can run it | has `--json` | not timed; no model turn, change unknown |
| `claude usage` / `claude status` subcommand | `claude --help` | **absent** | none | none | not applicable | not timed; no model turn |
| OpenTelemetry | docs `monitoring-usage` | not run; a search for `rate_limit`, `quota`, `utilization` found no allowance metric | unknown | unknown | documented; contents beyond that search unknown | unknown; unknown |

Transcript command: `measure.sh` (passive). It scanned 1583 transcript files in 5.5 s and printed only these fields. A first, throwaway field-name scan also saw `error.rateLimits`, with no leaf field printed.

## Claude: what a worker gets

`packages/agents/src/claude-code.ts` starts an interactive `claude` with `--setting-sources ""`, a rendered `--settings` file (permissions, `env`, the role's `hooks`, no `statusLine`), `--mcp-config` and `--strict-mcp-config`. An account may set `CLAUDE_CONFIG_DIR`.

- The owner's `~/.claude/settings.json` has a `statusLine`, and the owner's script reads `rate_limits`. Workers do not load user settings, so they do not get it.
- For the status line, the adapter would have to put a `statusLine` command in the rendered settings, and that command would have to write the two windows where the factory reads them. The docs say it needs workspace trust (which the adapter already checks with `isTrusted`), runs locally without tokens, and has `rate_limits` only after the first API response.
- For `/usage`, a worker needs nothing. The probe returned data with `--setting-sources ""`. For an account with its own `CLAUDE_CONFIG_DIR`, the factory would have to pass that variable; the script refuses it, so this is untested.

## Not verified

- The status line, `rate_limit_event`, `StopFailure` and response headers, live.
- `/usage` with a second account, with `CLAUDE_CONFIG_DIR`, with an expired login, at an exhausted window, or called repeatedly.
- Whether the percentages match claude.ai's usage page.
- Whether the launch wrote to Claude Code's own state. `--no-session-persistence` was set.

## Codex: recommendation

- **Primary:** read the `x-codex-primary-*` and `x-codex-secondary-*` response headers in an `after_provider_response` handler of the extensions the factory already loads into pi (foreman, curator, lead). This costs no extra turn. It needs `transport: "sse"` in the `settings.json` of the factory's pi directory; today there is none, so pi uses `auto`, and pi's docs say the event does not fire over WebSocket. Readings are only as fresh as the last pi run.
- **Fallback:** the failed run's `errorMessage`. pi's source builds "You have hit your ChatGPT usage limit (plan). Try again in ~N min." from a 429, and `spawnPi` throws it. It does not say how full the window is, and it does not prove exhaustion: pi builds the same text for any 429 (see [At a limit](#at-a-limit-mid-run)). Not seen live.
- **None verified:** a reading that needs no model turn, for the factory's account.

## Codex: which login the factory uses

- `packages/sf/src/pi.ts`: `spawnPi` starts `pi` in print mode with `HOME`, `USER`, `TMPDIR`, `LANG`, a `PATH` with the running Node first, and one `SF_*` context (the curator also gets `XDG_CONFIG_HOME`). No `OPENAI_*`, `CODEX_*` or `PI_*` variable passes.
- `agentDir` makes `<state>/pi-agent`, whose `auth.json` is a link to `~/.pi/agent/auth.json`. It is passed as `--agent-dir`, so an interactive shell's own choice of pi directory does not apply.
- `isolation` passes `--no-extensions -e <one extension> --no-builtin-tools --tools … --no-mcp --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve --offline`.
- The factory's pi directory has no `settings.json`. pi's defaults are then `transport: "auto"` and agent-level retry on, 3 retries.
- Roles on this login: foreman and curator (`openai-codex/gpt-6.2-sol`), lead (`openai-codex/gpt-6-luna`). ADR 0047 names `openai-codex/gpt-6.3-astra` for the driver; `.factory/workers/driver/worker.md` does not exist yet.
- **Refresh and save** (pi 1.11.0, `pi-ai/dist/auth/resolve.js`, `core/auth-storage.js`): pi refreshes an OAuth token within five minutes of expiry, under a file lock on the resolved path, and writes it in place. So a factory run that refreshes writes the owner's file through the link.
- **Codex CLI is a different account:** the passive run compares the account and user claims of both sign-ins in memory: `sameAccount false`, `sameUser false`. No Codex CLI reading below says anything about the factory's allowance.

## Codex: passive run

`measure.sh`, Codex lines (no model call; the whole run took 8.2 s):

```
piVersion: "1.11.0"
codexVersion: "codex-cli 0.172.0"
codexLogins: {"pi":{"type":"oauth","plan":"prolite","hoursLeft":234},"cli":{"mode":"chatgpt","apiKeyStored":false,"plan":"business","hoursLeft":131,"hoursSinceRefresh":109},"sameAccount":false,"sameUser":false}
piAuthCheck: {"status":"ready","provider":"openai-codex","authType":"oauth"}
factoryPiSettings: "absent"
piSessions: {"files":9,"allowanceKeys":{},"seconds":0.006}
factoryRuns: {"files":729,"allowanceKeys":{},"seconds":0.725}
codexSessions: {"files":17,"allowanceKeys":{"rate_limits":158,"rate_limit_reached_type":158},"tokenCountRecords":158,"withAWindow":0,"latest":{"at":"2026-12-01T14:26:32.244Z","limit_id":"codex","plan_type":"business","primary":null,"secondary":null},"seconds":0.033}
```

## Codex: the live probe

One pi launch on the factory's sign-in, the command in the ledger. It used a new temporary pi directory holding only the link to `auth.json` and `{"transport":"sse","retry":{"enabled":false,"maxRetries":0,"provider":{"maxRetries":0}}}`, an empty working directory, no session, no tools, a fixed prompt, a 60 s limit, and a temporary extension that wrote only header names, numbers, short words and event types. It differs from a factory run in the transport, the retry settings, the extension and the model options. Before the real launch it ran against a local fake server with a fake sign-in: one request on a 200 and one on a 429, and a second launch refused by the ledger.

```
piLogin: {"type":"oauth","plan":"prolite","hoursLeft":234}
requests: 1
response: {"status":200,"headers":{"x-codex-active-limit":"premium","x-codex-credits-balance":"withheld","x-codex-credits-has-credits":"withheld","x-codex-credits-unlimited":"withheld","x-codex-plan-type":"prolite","x-codex-primary-over-secondary-limit-percent":0,"x-codex-primary-reset-after-seconds":579535,"x-codex-primary-reset-at":1798900660,"x-codex-primary-used-percent":1,"x-codex-primary-window-minutes":10080,"x-codex-secondary-reset-after-seconds":0,"x-codex-secondary-reset-at":"withheld","x-codex-secondary-used-percent":0,"x-codex-secondary-window-minutes":0,"x-codex-turn-state":"withheld"}}
streamEventTypes: ["response.created","response.in_progress","response.output_item.added","response.content_part.added","response.output_text.delta","response.metadata","response.output_text.done","response.content_part.done","response.output_item.done","response.completed"]
rateLimitEvents: []
message: {"stopReason":"stop","failed":false,"input":99,"output":5,"costUsdAtListPrice":0.0000124}
process: {"exit":0,"timedOut":false,"seconds":1.159}
```

- **Used and remaining:** primary window 1% used; 99% remaining is derived. No token or request count.
- **Window and reset:** 10080 minutes, `reset-at` 1798900660 (2027-01-02T14:37:40Z). The secondary window reports 0 minutes and 0%, read here as "no second window on this plan"; that reading is an inference, and its `reset-at` value did not match the number filter.
- **Scope:** the signed-in ChatGPT account's Codex plan. The header plan equals the plan claim of the factory's sign-in. `active-limit` is `premium`; what it covers is unknown.
- **Credits:** header names present, values withheld by the script.
- **SSE events:** no `codex.rate_limits` event in this response. What `response.metadata` holds was not read.
- **Sign-in:** `~/.pi/agent/auth.json` kept its size and modification time.

## Codex: surfaces

| Surface | Source and field | Observed | Used / remaining, reset, scope | Stability / docs | Elapsed, allowance cost |
|---|---|---|---|---|---|
| pi response headers | extension `after_provider_response`, `event.headers["x-codex-*"]` | as above | used %, window, reset; factory account | pi `docs/extensions.md`; header names undocumented; not over WebSocket | 1.2 s with a turn; change unknown |
| pi stream events | extension `provider_stream_event`, `data.type`, `rate_limits` | **no rate-limit event** over SSE; WebSocket, the factory's default, not run | unknown | event documented; a `codex.rate_limits` type is unverified against the real service | same turn |
| pi error on a limit | `message_end.message.errorMessage`; factory run records `<state>/…/runs/*.jsonl` | not seen; in source | exhaustion, minutes to reset | source only | none beyond the failed run |
| pi existing records | `~/.pi/agent/sessions`, factory `orders`, `lead`, `requests` JSONL | no `x-codex*`, `rate_limit*` or `used_percent` key in 738 files | none | session format has token usage only | 0.7 s, none |
| pi headless JSON | `--mode json`, `message_end.message.usage` | tokens and list-price cost | run usage, no allowance | pi `docs/json.md` | part of the turn |
| pi commands | `pi --help`, `pi auth check --no-refresh --json`, slash commands | `ready`; no usage or status command among slash commands | none | `pi auth --help` | no turn |
| Codex CLI app server | `codex app-server`, JSON-RPC `account/rateLimits/read` | `limitId codex`, `planType business`, `primary` and `secondary` **null**, `hasCredits true`, `unlimited false`, `individualLimit` present | no window; **another account**. `individualLimit` values not read | app server is marked experimental; field names from `generate-json-schema` | 3.0 s, no turn |
| Codex CLI session records | `~/.codex/sessions/**`, `payload.rate_limits` of `token_count` | 158 records, none with a window; latest 2026-12-01 | unknown; another account | undocumented | 0.03 s, none |
| Codex CLI `/status`, `exec --json`, hooks, status line | terminal, stdout | not run | unknown | docs not read | unknown |
| pi interactive footer or status line | terminal | not inspected; the factory runs pi in print mode | unknown | unknown | unknown |

`--codex-usage` uses a new `CODEX_HOME` holding only a link to `~/.codex/auth.json`, and refuses if the token is within 24 hours of expiry or was refreshed 7 or more days ago. The file kept its modification time.

## Codex: not verified

- Headers or events over WebSocket, or in a real factory run with its extension. Whether `transport: "sse"` changes anything else for the factory.
- A 429 from the real service, an exhausted window, a second reading, and agreement with OpenAI's usage page.
- Other plans' windows, for example a five-hour primary window. Read `window-minutes`; do not assume which window is primary.
- The driver: whether pi-durable hosting gives these events (ADR 0047).
- Which `pi` binary the factory's own `PATH` finds. From this shell there is one, 1.11.0.
- Whether Codex CLI shows windows for a plan other than `business`.

## At a limit mid-run

Step 3. No model turn, no provoked limit. **Observed** means an existing record or a local run of installed code showed it. **Documented** means the provider's page, read on 2026-12-26 (`.md` form of `code.claude.com/docs/en/<page>`). **Source** means read in installed code, not run. **Unverified** means none of these.

### What the existing records show

`measure.sh --limit-evidence` prints fixed labels, numbers and times only. It took 9 s. The lines that carry the findings:

```
claudeTranscripts: {"files":1595,"factoryAttemptTranscripts":337,"attemptRecords":338}
claudeApiErrors (one row per line below; `factory` = the transcript of a factory attempt):
  rate_limit 429, window five_hour, quota rejected, text plan_limit, factory false: 5, latest 2026-10-23, resetsAt 1792780800
  rate_limit 429, window five_hour, quota rejected, text other,      factory false: 3, latest 2026-11-27, resetsAt 1795819200
  server_error, no status, no quota, factory false: 6
  authentication_failed, no quota: factory true 1, factory false 1 (403)
afterPlanLimit: model_output_before_reset 4, no_later_model_output 3, all factory false
factoryAttemptsWithPlanLimit: []
piSessionErrors: {"files":10, error/other: 8, aborted: 2, retries: none}
factoryPiErrors: {"files":736,"errors":[],"retries":[]}
piRetryRule (pi 1.11.0), is the message retried:
  "You have hit your ChatGPT usage limit (plus plan). Try again in ~90 min."   false
  "You have hit your ChatGPT usage limit (plus plan). Try again in ~500 min."  true
  "429 Too Many Requests" true, "529 overloaded" true, "insufficient_quota" false
```

- **No factory attempt and no factory pi run has a limit record.** What the factory does at a real limit has never been observed.
- `afterPlanLimit` counts what follows a rejection in the same transcript. It does not show whether anything waited, or why output came before the reset.
- No transient throttle or 529 record was identified. The `claudeApiRetries` rows of the output have no HTTP status, so their cause is unknown.

### Claude Code

| Surface | Subscription limit | Label |
|---|---|---|
| Interactive (what a worker is) | The session stays open, waits and continues by itself after the reset. On by default for a claude.ai login (v2.1.234 or later). It stops after three continuations. With it off, an options menu opens once per reset window. Exiting ends the wait. (`interactive-mode`) | documented, unverified here |
| Print mode, stream JSON | An API error that ends the run gives `is_error: true` with `subtype: "success"` (`headless`). A failed run exits non-zero; the code for a limit is not stated. No automatic-continue menu (`interactive-mode`). With `CLAUDE_CODE_RETRY_WATCHDOG`, `system/api_retry` carries `usage_limit.resets_at` while it waits | documented, unverified |
| SDK stream | `rate_limit_event` with `status: "rejected"`; `api_error_status` on the result (`agent-sdk/typescript`) | documented, unverified |
| Hooks | `StopFailure` fires instead of `Stop` when an API error ends the turn, with `error`, `error_details`, `last_assistant_message`; its output and exit code are ignored (`hooks`). A quota 429 is `rate_limit` (`agent-sdk/typescript`). Whether it fires while automatic continue waits is not stated | documented, unverified |
| Transcript | An assistant record with `isApiErrorMessage`, `error: "rate_limit"`, `apiErrorStatus: 429`, and a quota object with `status: "rejected"`, `rateLimitType`, `resetsAt` | **observed**, 8 records, all `five_hour` |
| Process exit | Not recorded in transcripts | unverified |

**Telling the cases apart** (`errors`, documented unless marked):

| Case | What it looks like | Retried by Claude Code |
|---|---|---|
| Subscription exhaustion | `You've hit your session limit · resets …` (also weekly, Opus, Sonnet); blocks until the reset | the docs describe a wait, not a retry |
| Transient throttle | `API Error: Server is temporarily limiting requests (not your usage limit)`; no unified quota headers | yes, with backoff (v2.1.199 or later) |
| Overload | 529; `overloaded` on `api_retry`, but `server_error` on `StopFailure` and on the final message | yes, then `Repeated 529 Overloaded errors` |
| Other | `authentication_failed`, `server_error`, `invalid_request` and more | depends on the error |

- **Best signal found:** a quota object with `status: "rejected"` and a `resetsAt`. It was on every observed `rate_limit` record. It has **not** been checked against a real throttle, so that throttles lack it is an inference from the docs' header rule.
- `error: "rate_limit"` or status 429 alone is not shown to separate exhaustion from a throttle. Nor is the text: 3 of the 8 rejected records did not match the limit wording.

### Codex through pi

| Surface | At a limit | Label |
|---|---|---|
| Error text | For an HTTP error whose code is `usage_limit_reached`, `usage_not_included` or `rate_limit_exceeded`, **or whose status is 429**: `You have hit your ChatGPT usage limit (plan). Try again in ~N min.` (`pi-ai/dist/api/openai-codex-responses.js:1251-1257`) | source |
| WebSocket, the factory's default | `Codex error: …` or the failed response's own message (same file, 562-573): not the text above | source |
| Retries | The provider layer retries some 429s first (299-305). The agent-level rule does not retry the usage-limit text, unless a number in it looks like a status, such as `~500 min` | source; the rule **observed** on made-up messages |
| JSON mode exit | 0 on a model error: only text mode sets the exit code (`modes/print-mode.js:119-139`; also the comment at `packages/sf/src/pi.ts:99`) | source |
| Interactive pi, Codex CLI | The factory uses neither | unverified |

No Codex signal that separates exhaustion from a throttle was verified. The text cannot: it is built for both.

### What the factory recognizes and records now

It recognizes no limit, throttle or overload. It stores no reset time and it never waits for one.

**Workers (Claude Code).**

- `packages/agents/src/claude-code.ts:101-111` and `169-182`: an interactive session. The settings set neither `autoContinueAtUsageLimit` nor the retry watchdog, and `launch.ts:35,52-54` drops inherited `CLAUDE*` variables. So the documented default, to wait, should apply unless the account sets otherwise.
- `packages/sf/src/attempt.ts:44-70`: the wrapper ends the agent at the role's time limit, or 5 s after hc stops reporting `working` or `blocked` once a turn is counted. **Which status hc reports during a limit wait is unverified.** It decides the result (a report over the role's diff limit is `over_diff`):

| If | `result` (`attempt.ts:191-192`) |
|---|---|
| hc reports the turn as over | `no_report`, and the waiting session is killed |
| hc still reports `working` or `blocked` until the time limit | `over_minutes` |
| Claude Code continues and finishes | `reported`, as normal |
| the CLI exits | `no_report` |
| the terminal disappears | `lost` (`db.ts:649-656`, `reconcile.ts:31-44`) |

- `packages/agents/src/direction.ts:21-29` takes the last assistant text without looking at `isApiErrorMessage`. So a final limit error would become the attempt's `summary` (`attempt.ts:188-205`). No field marks it as an error. This is from the source; no factory record shows it. An unreadable transcript gives no text (`direction.ts:56-63`).
- `.factory/hooks/memory/hooks.json:87-97` registers `StopFailure` for ai-memory only. `sf` receives nothing from it.
- **Charging:** every attempt except `not_started` counts against the task (`db.ts:1915-1916`; `attempts: 3` in `.factory/factory.yaml:34`). A limit-ended attempt is charged, as `no_report`, `over_minutes` or `lost`. `attempt.ts:243` then wakes the foreman, which can start another attempt into the same window. That loop is an inference, not seen.

**pi roles (Codex).** `packages/sf/src/pi.ts:94-103` turns any `errorMessage` into a plain `Error` with at most 300 characters, with no category; `pi.ts:117` also rejects a stop reason other than `stop`. The factory adds no retry.

| Role | On failure | Where |
|---|---|---|
| Foreman | Reason `foreman failed: …`. An attempt it had claimed becomes `not_started`, so it is not charged; its decisions are voided; the order is blocked, with a fixed next step that names the foreman's "sign-in or allowance" among possible causes whatever the error was. An open order that became blocked then asks the lead again, on the same subscription | `wake.ts:224-233`, `253-254`; `db.ts:1710-1722` |
| Lead | Logs the text, exits 1, drops the lead's waits, so orders start without an order of work | `lead-run.ts:45-51`; `db.ts:1193-1216`, `1057-1064` |
| Curator | The request becomes `failed` with the text. The run throws before the draft file is read, so a draft written before the error is not used | `curate.ts:101-117`; `pi.ts:100`; `curator-pi.ts:64-72` |

### What the factory's files hold

Counts from `inventory()` in the same run, over factory attempts only.

| Source | Usage | Account | Model | Timing | Gaps |
|---|---|---|---|---|---|
| `attempt.json` (338) | none | `account`: the config's account name (`start.ts:308`) | only inside `argv` (`claude-code.ts:171-172`) | `startedAt`, `limits.minutes` | no provider identity, plan or usage |
| `attempt-result.json` (335) | none | none | none | `startedAt`, `endedAt`; also `exitCode`, `signal` | no error category, no reset time |
| `attempts` table (`db.ts:39-56`, `90`, `215`; schema only, not opened) | none | none | none (`decisions.model` holds the foreman's) | `started_at`, `ended_at`; `minutes` is the limit | no exit code, category or reset |
| Claude transcripts (9320 assistant records) | tokens: input, output, cache read; `service_tier` | `accountUuid` and `organizationUuid` keys exist in some records; values not read | `message.model` | `timestamp`, `version`, `sessionId` | no allowance percent; quota only on a rejection |
| pi run and session files (3091 assistant records) | tokens and list-price cost | no account-like key | provider and model | `message.timestamp`; top-level `timestamp` on 1512 | no duration, allowance, reset or status field seen |

**These cannot give the subscription's allowance.** The allowance is one meter per account, shared by everything signed in to it. The files hold only what the factory's own runs wrote:

- Token counts have no known conversion to a share of a window, and no record says how large a window is.
- Interactive use, claude.ai, ChatGPT and other apps leave nothing in them.
- Other machines write their own files elsewhere.
- Other projects on this machine are outside a project's attempts, and the factory reads only its own transcripts.
- A rejection record says a window was full at one moment. No rejection says nothing.

Only a reading from the provider covers all of these: see the two recommendations above.

## Design

Step 4. Everything here is a **proposal**, not a decision. Current behaviour is cited from source (paths under `packages/sf/src` unless given); no design was built or run.

**Citations and line numbers,** here and in [At a limit](#at-a-limit-mid-run), are the source as inspected at `432e637`, this branch's HEAD at that time. Its merge base with `main` was `edbdc36`, and `git diff edbdc36 432e637` changes nothing outside this directory, so the lines are also those of `edbdc36`. The branch includes the feature-branch code of ADR 0052 (`featureOf`, `featureTarget`). A slice must keep the feature tables in `recordTables` (`db.ts:2173-2185`), and also run `packages/sf/test/feature-branch.test.ts` when it changes `launchAttempt`. `main` can move on; then find the code by function name.

### The Codex evidence gap

- **No reading of the factory's Codex account without a model turn was verified.** Codex CLI is a different account, so its app server says nothing about the factory.
- The only reading is a side effect of a turn (response headers, one 200 response seen). A held role makes no turn, so its reading only gets older.
- **A passed reset time is not fresh headroom.** After it, the window is `unknown` until a turn returns headers.
- **The generic 429 text is not confirmation** of exhaustion. Whether a real 429 carries `x-codex-*` headers, and whether pi calls the handler for it, is unverified.

### What the source says about today's admission

| Path | What it checks before starting | Gap |
|---|---|---|
| `sf start` → `claimAttempt` (`start.ts:378-391`, `db.ts:395`) | same event, or the same role already running on the order | no worker limit, attempt limit, waits or queue |
| Foreman `start_attempt` → `claimTask` (`foreman.ts:104`, `db.ts:1882`) | state, attempts used, `limits.workers`, waits | no allowance |
| Queued start → `startQueued` → `claimTask` (`wake.ts:146-183`) | the same | a `refused` answer blocks the order (`wake.ts:180`), so a hold must answer `queued` |
| `wakeQueued` → `longestQueued` (`detach.ts:45`, `db.ts:1972`) | oldest first, one for each freed worker | a held oldest start would be picked every time, and those behind it never (head-of-line) |

Also from source:

- **Limits are per database; the allowance is not.** `limits.workers` counts running tasks of one `sf.sqlite`: a project's, or the old shared one (`state.ts:42-46`). One subscription serves every project and every other app.
- **The foreman's extension cannot find the shared state directory.** It gets `context.state = paths.root` (`wake.ts:47`, `foreman.ts`), so `statePaths(…).top` there is the project directory. A shared file's path must be passed to it.
- **A queued start needs an event** (`queuedStart` joins `events`, `db.ts:1951`), and keeps only `order_id, n, note, event_id, queued_at`. It does not know its provider or account.
- **The Codex login is not the factory's account.** `x-sf.account` selects the Claude login; pi reads `~/.pi/agent/auth.json` whatever the factory says.
- **Models.** Workers are Claude (planner, reviewer and tester-fixer `opus`; implementer and spiker `sonnet`, the default of `factory.yaml`). Foreman, curator and lead are Codex. So Codex holds stop control roles, and Claude holds stop workers.

**Reconciliation gaps:**

- `reconcile` runs on `sf start`, every wake, `sf reconcile` and `sf roster`. Nothing runs it when no command does.
- It settles a vanished attempt as `lost`, which is charged (`reconcile.ts:31-44`), without reading the transcript.
- `recordResult` and `finishAttempt` are separate writes (`attempt.ts:209,229`). A wrapper killed between them leaves a result that `settleLost` keeps.
- `releasedOrders` (`db.ts:1124`) wakes a dependent order that has an unhandled event, or a queued start while no task runs (`reconcile` passes `skipLocked`). Two such held orders would wake each other without end (from source, not run). `unhandledOrders` and `endLeadRun` need the same filter.

### Slices

Each is one work order and merges without the later ones. Order: 1, then 1B and 2; 5 any time after 2; 3 after 1B and 2; 4 and 6 after 3. So the timed resume of Claude work waits for the Codex slices, because slice 4's checks cover deferred runs. Test files marked "new" do not exist.

#### 1. Readings and policy, with the Claude reader

- **Purpose:** one cache of allowance readings for all projects, and a pure function that answers `open`, `slow` or `hold`. No behaviour changes.
- **Source:** `packages/contracts/src/allowance.ts` (new), `contracts/src/index.ts`, `packages/agents/src/claude-usage.ts` (new; runs `claude -p /usage` with the probe's flags, in the environment of `launchEnvironment` for the factory's account, from the repository so that the tree rule of ADR 0022 applies), `agents/src/index.ts`, `packages/sf/src/allowance.ts` (new).
- **Tests:** `packages/agents/test/claude-usage.test.ts` (new, stand-in `claude`), `packages/sf/test/allowance.test.ts` (new).
- **Depends on:** nothing.
- **Stored:** `<top>/allowance.json`, mode 0600, written atomically under a lock. No token, account id or raw output.

  ```json
  {"version":1,
   "meters":{"claude/<account name>":{"readAt":"ISO","source":"claude-usage","windows":[
     {"window":"weekly_scoped","model":"Fable","windowMinutes":null,"usedPercent":30,"resetsAt":"ISO"}]}},
   "holds":{"claude/<account name>":[
     {"window":"session","model":null,"cause":"threshold","since":"ISO","until":"ISO or null","tries":0},
     {"window":"weekly_scoped","model":"Fable","cause":"threshold","since":"ISO","until":"ISO or null","tries":0}]}}
  ```

  An account has at most one hold for each pair of `window` and `model`, so a new hold replaces only its own pair. A role is held while any hold of its account applies to its model. A hold that names no window, such as `limit_error`, has `window: null`.

  Codex meters use the key `openai-codex/pi` and keep the header plan word.
- **Policy:** the worst applicable window decides. A model-scoped row applies only to roles whose model matches its label, ignoring case; the match of a config alias such as `opus` to a label is untested. A reading older than its freshness limit, or past its `resetsAt`, is `unknown`, never 0%. A failed or malformed read keeps the last reading and its age. A recorded hold does not lapse with a stale reading. **One rule clears a Claude hold:** a fresh reading, taken after the hold's `since` and after its `until` if known, that puts the hold's window below the `hold` threshold (`slow` or `open`). A reading without that window's row is `unknown` and keeps the hold. Only the one admitted run clears a Codex hold (slice 4).
- **Acceptance:** tests show each level from a fixed reading; a scoped row holds only its model; an expired, missing or malformed reading is `unknown`; the file holds only the fields above; two writers lose no hold; a session hold and a model's weekly hold of one account are both kept, and clearing one leaves the other; a hold survives its reading going stale; a reading after `until` that says `slow` clears it, and one taken before `since` does not; an account that may not run in the repository is not read.

#### 1B. Codex readings from the factory's own turns

- **Purpose:** record `x-codex-*` headers on turns the factory already makes.
- **Source:** `packages/sf/src/allowance-pi.ts` (new, an `after_provider_response` handler), `foreman.ts`, `curator.ts`, `lead.ts` (register it), `pi.ts` (write `{"transport":"sse"}` to the factory's `pi-agent/settings.json`), and the three callers that pass the path of `allowance.json` to the run.
- **Tests:** `packages/sf/test/allowance-pi.test.ts` (new), `tools.test.ts`, `canary.test.ts`.
- **Depends on:** 1.
- **Acceptance:** with a stand-in event, the cache gets used percent, window minutes and reset, and no other header; a response without the headers changes nothing; a handler error does not fail the run; the canary test still passes. The owner then confirms one real foreman run updates the cache: SSE in a factory run is unverified.

#### 2. One admission for queued, initial and direct starts

- **Purpose:** `slow` reduces the worker limit, `hold` starts nothing, and held work of one provider does not block another's.
- **Source:** `db.ts` (migration: `queued_starts.allowance_key TEXT`; `claimAttempt`, `claimTask`, `longestQueued`, `releasedOrders`, `unhandledOrders`, `endLeadRun`), `start.ts`, `wake.ts`, `foreman.ts`, `detach.ts`, `reconcile.ts`.
- **Tests:** `packages/sf/test/queue.test.ts`, `start.test.ts`, `tools.test.ts`, `wake.test.ts`, `waits.test.ts`, `move.test.ts`.
- **Depends on:** 1.
- **How:**
  - The reading is refreshed before the claim, outside the transaction. The claim gets one verdict and key for each role, as it gets `minutes` now, because a model-scoped window depends on the role.
  - The foreman's extension cannot read the account: pi gets no `SF_CONFIG_DIR` (`pi.ts`). So the wake refreshes before it runs pi and passes the path of `allowance.json` in the context; the extension only reads it.
  - `slow`: the worker limit becomes 1 for that factory's claim. `hold`: `claimTask` writes the queued start with its key and answers `queued`; the foreman is told it waits for allowance and to stop.
  - Direct `sf start` has no event, so it is **refused** with the window and reset before `claimAttempt` makes any row. Under `slow` it is refused while a task runs.
  - `startClaimed` checks again, so that an attempt claimed hours ago, before a reboot, is not started into a hold. It goes back to the queue: as in `failRun`, the unstarted attempt becomes `not_started` with no `event_id`, or `claimTask` would refuse the event.
  - `queued_starts.allowance_key` names the account and the role's model. `longestQueued` drops held keys, and `slow` ones while a task runs, **before** its limit; otherwise a `slow` oldest start still blocks a newer open one.
  - `reconcile` rechecks holds and wakes as many queued starts as there are free workers, not one.
- **Acceptance:** at `hold` none of the three paths makes a terminal or an attempt, and no order is blocked; at `slow` a second start queues; with the oldest start held, or `slow` while a task runs, and a newer open one of another key, the newer one starts; two held dependent orders do not wake each other; after the hold clears, `sf reconcile` with nothing running starts the queued tasks.
- **Limit:** the count is per database, so projects can together pass the `slow` number.

#### 3. Codex roles defer instead of blocking

- **Purpose:** a held control role keeps its input. No order is blocked, no request fails, and no lead wait is dropped because of a hold.
- **Source:** `wake.ts`, `lead-run.ts`, `curate.ts`, `reconcile.ts`, `db.ts`, `detach.ts`.
- **Tests:** `packages/sf/test/wake.test.ts`, `lead-run.test.ts`, `lead-rerun.test.ts`, `curate.test.ts`, `tools.test.ts`.
- **Depends on:** 1, 1B, 2.
- **Stored:** `deferred_runs(kind, id, allowance_key, at)`, with kind `foreman`, `lead` or `curator`; `tasks.event_id`, so that a repeated event does not add its task twice. `sf move-state` must copy both (`recordTables`).
- **How:**
  - **Before a run**, at `hold`: exit without calling pi. The event stays unsettled and the order open.
  - **Foreman fails with the limit text**: proposed, a `limit_error` hold with a backoff of 15, 60, then 240 minutes. Give back the claim and void the decisions as `failRun` does (`db.ts:1710`), but do not block. After the third, block as today. Nothing is recorded as exhaustion.
  - **Lead**: a deferred repository keeps its held orders. `reconcile` must not treat its ended run as failed (`lead-run.ts:45-51`, `reconcile.ts`).
  - **Curator**: the request stays `running`, and `failKilled` (`curate.ts:40`) skips a deferred one.
  - **Resume, without the timer of slice 4:** `reconcile` wakes a deferred run once its backoff or the known reset has passed. For Codex it admits **one** run, whose headers or success clear the hold.
  - **Driver** (ADR 0047; not built): its turns use the same check, and it states a hold in code-written text, not through the model.
- **Acceptance:** with a stand-in pi, at `hold` no run starts and the order stays `open` with its event; a run that added a task and then failed with the limit text leaves one task after the retry; a held lead keeps its waits across `sf reconcile`; a held curator request is not `failed`; an authentication error blocks or fails as today.

#### 4. Resume at the reset, with no attempt ending

- **Purpose:** held work restarts while the app is closed.
- **Source:** `allowance-wake.ts` (new; `sf allowance-wake <key>`), `main.ts`, `detach.ts`, `reconcile.ts`, `allowance.ts`.
- **Tests:** `packages/sf/test/allowance-wake.test.ts` (new, short injected times), `wake.test.ts`.
- **Depends on:** 2, 3.

| Trigger | Closed app | After reboot | Judgment |
|---|---|---|---|
| Driver | yes, while it runs | restored by hc (ADR 0047, unverified) | not built, optional, one per project; the floor must work without it (ADR 0035) |
| Roster or other `reconcile` | no | at the next command | existing, and the source of truth: keep it |
| One-shot delayed wake | yes (detached like a wake; not tested) | lost | **add**: the smallest thing that acts with no event |

- **How:** a new hold arms one detached process per account key, guarded by a lock. At most every 60 s, without asking the provider, it rereads the key's holds and compares the wall clock with the earliest `until`, so a hold added later is seen. At that time it rechecks once, reconciles every database, arms itself for the next hold if one remains, and exits. `reconcile` re-arms a missing timer and resumes an overdue hold. Only wakes and owner commands arm it: the foreman's extension does not have the state and config directories.
  - **Claude:** clear a hold and resume by slice 1's rule: a fresh `/usage` reading with its window below the `hold` threshold (`slow` or `open`). A failed read keeps the hold and extends the backoff.
  - **Codex:** after the reset or the backoff, admit **one** waiting control run, real work and not a synthetic probe. Its headers or success clear the hold; a limit error extends it.
- **Why an exception:** existing wakes need an event or a command, and neither happens when all work is held. This is a sleeping process of ours, possibly for days, so it needs an ADR.
- **What it does not cover:** after a reboot, nothing moves until `sf` runs or the app opens. Closing that needs a kept hc terminal or launchd (owner choice).
- **Acceptance:** with no attempt running and the app closed, a queued start begins after `until`; two arms make one process; killing it and running `sf reconcile` after `until` also starts the work; an unknown `until` backs off; Codex admits one run, not all.

#### 5. An attempt that the allowance ended

- **Purpose:** record it, charge nothing, retry only when admitted.
- **Source:** `packages/agents/src/direction.ts`, `packages/contracts/src/agent.ts`, `packages/sf/src/attempt.ts`, `db.ts`, `reconcile.ts`, `wake.ts`, `allowance.ts`.
- **Tests:** `packages/agents/test/direction.test.ts` with fixtures, `packages/sf/test/sf.test.ts`, `queue.test.ts`, `move.test.ts`.
- **Depends on:** 1, 2.
- **Confirmed** means: the transcript's last model record is an API error with a quota object `status: "rejected"` and a `resetsAt`, with no model output after it, and the attempt did not report. Only `five_hour` records of this shape were observed, none from a factory attempt and none checked against a throttle. **Anything else behaves as today** and is charged.
- **Stored:** `ALTER TABLE attempts ADD COLUMN allowance TEXT` (JSON `{window, resetsAt}`), and the same field in `attempt-result.json`. `result` keeps its value (`no_report`, `over_minutes` or `lost`), because a new one would rebuild `attempts` and `proofs`. The two counts of used attempts (`db.ts:1915`, `claimTask`; `db.ts:2052`, `orderHistory`) skip rows that have it.
- **How:**
  - Write the column with the result, and have `settleLost` read the transcript first, so reconcile cannot charge a confirmed one.
  - Before anything is woken, record a hold for the account and the rejection's window (`five_hour` is stored as `session`; `until` = the rejection's `resetsAt`). Other holds of the account stay. Without it, a cached `open` reading would restart the task into the same window.
  - Nothing new ends a waiting session. The wrapper ends it as today (hc's status, or the time limit), then classifies.
  - In the transaction that ends it, insert `ended:<id>` already settled, and a queued start under that event id. No foreman run, so no loop; the existing queue and `startClaimed` restart it.
  - A direct attempt, with no foreman, is recorded only.
  - After 3 such endings of one task since the owner's last input, block: a guard against a wrong classification.
  - Do not take the error text as the summary.
- **Unfinished changes:** leave them uncommitted in the worktree, as for any attempt that did not report `done`. The next brief says they came from the cut-off attempt. Never stash, reset or commit them. As today, a dirty worktree is not rebased (`start.ts:260`), its lines count toward the next attempt's diff limit, and a review refuses it (`start.ts:256-258`).
- **Acceptance:** a fixture transcript ending in a rejection gives the column, an unchanged attempt count, a queued start and no foreman run; the same without `rejected`, or with later output, is charged as today; killing the wrapper gives the same result through reconcile; the worktree's changes are still there; with a fresh-looking `open` reading cached, the queued start does not begin.

#### 6. The roster says why and until when

- **Source:** `db.ts` (`rosterRows`), `packages/sf/src/roster.ts`, `curate.ts` (`curate list`), `main.ts`, `herdr-app/mods/sf-roster/main.js` and `rows.js`, `herdr-app/test/sf.sh`.
- **Tests:** `packages/sf/test/sf.test.ts`, `queue.test.ts`, `curate.test.ts`; the mod by hand with the stand-in `herdr-app/test/sf.sh`.
- **Depends on:** 2, 3.
- **Shape:** each held order and request gets `hold: {role, provider, window, usedPercent, until, readAt}`, with `null` for what is unknown.
- **How:** one line such as `Waits for Claude allowance · weekly 96% · resets Jan 1 09:00`, or `reset unknown`. The mod does not show `queued` today. While it watches its files, its timer re-reads only while a foreman, merge or curator run is under way, after a change it saw, or each minute while a task runs (`main.js:50-57`), so it must also refresh while something is held, or an open roster never reconciles.
- **Acceptance:** the JSON holds the field for a held worker, foreman and curator; the stand-in shows both texts; with only held work the mod reads again within 60 s. Whether `sf-carbon-desk` needs the line was not checked.

### ADR changes

No accepted ADR is edited. `main` has ADRs up to 0055, so the next free number is 0056.

| New ADR | Slices | Replaces |
|---|---|---|
| Admission by subscription allowance, and timed resume | 1, 2, 4 | **0031**: a start can wait with no attempt running and be woken by time; a held start is passed over in the first-come order. **0025**: a second exception to "no long-lived process of ours", the sleeping timer. **0035**: "Two projects share nothing in state", for `allowance.json` |
| A run ended by the allowance is not charged | 5 | the charge for every attempt that started |
| Codex control runs wait | 1B, 3 | **0026**: a failed run can wait instead of count against the order; an extension handler is a new writer beside tools and wrapper; the factory's pi directory gets settings |

- **0047** stays: a hold is not a new blockage and gets no model turn; the driver must use the same admission and is not the resume mechanism.
- **0022** needs no change if the usage reader takes its environment from `launchEnvironment` (slice 1). It runs `claude` without `sf launch`, so the first new ADR should say so.
- **0012** needs no change: a transcript that cannot be parsed leaves today's behaviour. The second new ADR should say that the transcript now also decides the charge.

### Choices for the owner

The defaults are proposals. None rests on a measurement of how fast the factory uses a window.

| Choice | Proposed default | Why, or what it costs |
|---|---|---|
| `slow` threshold | 80% used | one worker at a time |
| `hold` threshold | 95% used | running attempts still spend after it |
| Interactive headroom | the 5% above `hold`; no separate reserve | a higher reserve leaves more for your own sessions |
| Missing or stale reading | treat as `slow` | a broken reader must not stop the factory; `hold` is safer and can strand work |
| After a confirmed rejection | hold until a fresh reading after the reset is below `hold` (Claude) or one run succeeds (Codex) | a reset time alone is not trusted |
| Codex control reserve | lead, foreman and curator hold at 97% | a held lead keeps its orders (slice 3), so holding it earlier would stop every newly handed-in order while the foreman may still run |
| Freshness | Claude 5 min, at most one read a minute; Codex 30 min | no safe request rate was tested |
| Codex limit text | defer 3 times, then block | or block at once, as today |
| Waiting Claude session | the wrapper ends it as today, then queue | it may hold a worker until the time limit; or end it on seeing a rejection, which needs the wrapper to poll the transcript |
| Cut-off changes | keep in the worktree | or commit them aside |
| Reboot | resume at the next `sf` run or app open | or a kept terminal or launchd |
| Detect a changed Codex login | compare the plan word only | a stored hash of the account claim is surer, and stores an identifier's trace |

## Probes and spend

| Probe | Turn | Elapsed | Subscription spend | Metered |
|---|---|---|---|---|
| `claude -p /usage` (step 1) | counted as Claude's one turn | 1.814 s | 0 tokens reported; allowance change unknown | 0 USD |
| pi on the factory's Codex login (step 2) | Codex's one turn | 1.159 s | 99 in, 5 out; allowance change unknown | 0 USD |
| `codex app-server` rate limits (step 2) | none | 3.0 s | none reported; allowance change unknown | 0 USD |
| Passive runs and `--limit-evidence` | none | 5.9 to 9 s | none | 0 USD |

Step 4 ran no probe.

## Checks

- `sh -n` on the script and `node --check` on its embedded program: passed. The passive run made no model call. `--live-claude` was not run again: the ledger's `<!-- turn:claude -->` line makes the script refuse.
- **`sf check`: not met.** This report records no passing `sf check`. Four things differ:
  - The planner's proposed steps each say to run no `sf` command except `sf check`, and that `sf check` passes.
  - The operative spiker instructions say to run `sf check` before reporting. The second attempt's brief allowed a typecheck-only `sf check` with throwaway directories; the briefs of the later attempts, including the review fix, said not to run it. An earlier version of this section said only that the brief forbade it, which was wrong for the second attempt.
  - Observed: in the first attempt `sf check` **failed** in the typecheck with `TS2688: Cannot find type definition file for 'node'`, because the worktree had no `node_modules`.
  - Second attempt: `npm ci --offline --ignore-scripts --no-audit --no-fund` added 21 cached packages and changed no tracked file. `npm run typecheck` then exited 0 in all seven workspaces. That is not the required check. No tests ran.
- `git status --porcelain -uall`: nothing outside this directory.
- Review fix: `sh -n` and `node --check` passed. The passive run exited 0 and left `git status` unchanged. `npm run typecheck` exited 0. No live flag, app-server probe, test suite, install or `sf` command ran. API credit spent: 0 USD, no model turn; the ledger is unchanged.
- Review fix, time limit: in copies with the probe's limit cut to 2 s, an empty `HOME`, an empty report and a stand-in `claude` that ignores SIGTERM and sleeps 20 s, `--live-claude` ended after 2.002 s with `killSignal: "SIGKILL"` and after 20.013 s without it. Both printed `timedOut: true`.

- Step 2: `sh -n` and `node --check` on the extended script: passed. `npm run typecheck` exited 0 in all seven workspaces. No test suite, `sf` command or install ran, and no `sf.sqlite` was opened.
- Step 2 API credit spent: 0 USD. One Codex turn on the subscription.
- `git status --porcelain -uall`: only `REPORT.md` and `measure.sh` in this directory.
- Step 3: `sh -n` and `node --check` on the extended script: passed. Only `--limit-evidence` was run; no live flag, app-server probe, test suite, install or `sf` command, and no `sf.sqlite` was opened. Its doc pages were downloaded without project data. API credit spent: 0 USD, no model turn.
- Step 4: no live flag, app-server probe, test suite, install or `sf` command, and no `sf.sqlite` was opened. `measure.sh` is unchanged. API credit spent: 0 USD, no model turn.
- Step 4, script: `sh -n`, and `node --check` on the embedded program, passed. The passive run exited 0 in 7 s and left `git status` unchanged. It printed only the fields named above. Whether `claude`, `codex` or `pi` contact their services for `--version`, `--help` or `auth check --no-refresh` was not checked.
- Step 4, ledger: a copy of the script and report, run with an empty `HOME` and stand-in `claude` and `pi`, refused `--live-claude` and `--live-codex`. The only launch was `claude auth status`.
- Step 4: `npm run typecheck` exited 0. `git diff --name-status` against the merge base with `main` adds only `REPORT.md` and `measure.sh`.
- Citation fix (a later review): the repository line citations in this report were compared with the source at `432e637` and corrected, with the statements about the roster mod's timer, `releasedOrders`, worker models and ADR numbers. Citations of installed pi files and the dated probe outputs were not rechecked. No probe, flag of `measure.sh`, test suite, install or `sf` command ran, and `measure.sh` is unchanged. API credit spent: 0 USD.
- Step 4 audit (a later attempt): the cited paths were compared with this branch's source, and the gaps found were fixed in the slices above. `sh -n` and `node --check` passed. The passive run exited 0 and left `git status` unchanged. A copy run with an empty `HOME` and stand-ins refused `--live-claude` and `--live-codex`; its only launch was `claude auth status`. `--codex-usage` has no ledger guard: it makes no model turn, but each run asks the provider, and it was not run. No live probe, test suite, install or `sf` command, and no `sf.sqlite` was opened. API credit spent: 0 USD.

## Ledger

| Provider | Time | Command | Elapsed | Reported usage | Allowance change |
|---|---|---|---|---|---|
| claude | 2026-12-26T21:32:56.845Z | `claude -p /usage --model haiku --output-format stream-json --verbose --safe-mode --setting-sources "" --strict-mcp-config --tools "" --no-session-persistence` | launched | unknown | unknown | <!-- turn:claude -->
| claude | 2026-12-26T21:32:58.672Z | (same launch ended) | exit 0, 1.814 s | turns 0, in 0, out 0, cost 0 USD | unknown |
| codex | 2026-12-26T21:38:45.330Z | `pi --mode json -p --no-extensions -e probe.ts --no-builtin-tools --no-tools --no-mcp --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve --offline --system-prompt "Reply with OK." --append-system-prompt "" --model openai-codex/gpt-6-luna --thinking off --no-session "Reply with OK."` | launched | unknown | unknown | <!-- turn:codex -->
| codex | 2026-12-26T21:38:46.498Z | (same launch ended) | exit 0, 1.159 s | in 99, out 5, list price 0.0000124 USD (not billed) | unknown |
