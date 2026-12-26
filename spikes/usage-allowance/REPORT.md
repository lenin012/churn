# Subscription allowance

macOS, 2026-12-26. Step 1: Claude Code 2.1.358 on a Max subscription. Step 2: the Codex sign-in that the factory's pi 1.11.0 uses, plan `prolite`; Codex CLI 0.172.0 is signed in to a different account (`business`). Step 3: what happens at a limit mid-run, and what the factory records.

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

- `packages/agents/src/claude-code.ts:101-111` and `169-181`: an interactive session. The settings set neither `autoContinueAtUsageLimit` nor the retry watchdog, and `launch.ts:35,52-54` drops inherited `CLAUDE*` variables. So the documented default, to wait, should apply unless the account sets otherwise.
- `packages/sf/src/attempt.ts:50-68`: the wrapper ends the agent at the role's time limit, or 5 s after hc stops reporting `working` or `blocked` once a turn is counted. **Which status hc reports during a limit wait is unverified.** It decides the result:

| If | `result` (`attempt.ts:185-189`) |
|---|---|
| hc reports the turn as over | `no_report`, and the waiting session is killed |
| hc still reports `working` or `blocked` until the time limit | `over_minutes` |
| Claude Code continues and finishes | `reported`, as normal |
| the CLI exits | `no_report` |
| the terminal disappears | `lost` (`db.ts:627-633`) |

- `packages/agents/src/direction.ts:21-29` takes the last assistant text without looking at `isApiErrorMessage`. So a final limit error would become the attempt's `summary` (`attempt.ts:185-206`). No field marks it as an error. This is from the source; no factory record shows it. An unreadable transcript gives no text (`direction.ts:56-62`).
- `.factory/hooks/memory/hooks.json:87-97` registers `StopFailure` for ai-memory only. `sf` receives nothing from it.
- **Charging:** every attempt except `not_started` counts against the task (`db.ts:1666-1667`, `attempts: 3`). A limit-ended attempt is charged, as `no_report`, `over_minutes` or `lost`. `attempt.ts:240` then wakes the foreman, which can start another attempt into the same window. That loop is an inference, not seen.

**pi roles (Codex).** `packages/sf/src/pi.ts:92-102` turns any `errorMessage` into a plain `Error` with at most 300 characters, with no category; `pi.ts:117` also rejects a stop reason other than `stop`. The factory adds no retry.

| Role | On failure | Where |
|---|---|---|
| Foreman | Reason `foreman failed: …`. An attempt it had claimed becomes `not_started`, so it is not charged; its decisions are voided; the order is blocked. An open order that became blocked then asks the lead again, on the same subscription | `wake.ts:200-209`, `224-226`; `db.ts:1484-1497` |
| Lead | Logs the text, exits 1, drops the lead's waits, so orders start without an order of work | `lead-run.ts:45-51`; `db.ts:994-1006` |
| Curator | The request becomes `failed` with the text. The run throws before the draft file is read, so a draft written before the error is not used | `curate.ts:101-116`; `pi.ts:100`; `curator-pi.ts:64-72` |

### What the factory's files hold

Counts from `inventory()` in the same run, over factory attempts only.

| Source | Usage | Account | Model | Timing | Gaps |
|---|---|---|---|---|---|
| `attempt.json` (338) | none | `account`: the config's account name (`start.ts:250`) | only inside `argv` (`claude-code.ts:171-172`) | `startedAt`, `limits.minutes` | no provider identity, plan or usage |
| `attempt-result.json` (335) | none | none | none | `startedAt`, `endedAt`; also `exitCode`, `signal` | no error category, no reset time |
| `attempts` table (`db.ts:38-55`, `89`, `214`; schema only, not opened) | none | none | none (`decisions.model` holds the foreman's) | `started_at`, `ended_at`; `minutes` is the limit | no exit code, category or reset |
| Claude transcripts (9320 assistant records) | tokens: input, output, cache read; `service_tier` | `accountUuid` and `organizationUuid` keys exist in some records; values not read | `message.model` | `timestamp`, `version`, `sessionId` | no allowance percent; quota only on a rejection |
| pi run and session files (3091 assistant records) | tokens and list-price cost | no account-like key | provider and model | `message.timestamp`; top-level `timestamp` on 1512 | no duration, allowance, reset or status field seen |

**These cannot give the subscription's allowance.** The allowance is one meter per account, shared by everything signed in to it. The files hold only what the factory's own runs wrote:

- Token counts have no known conversion to a share of a window, and no record says how large a window is.
- Interactive use, claude.ai, ChatGPT and other apps leave nothing in them.
- Other machines write their own files elsewhere.
- Other projects on this machine are outside a project's attempts, and the factory reads only its own transcripts.
- A rejection record says a window was full at one moment. No rejection says nothing.

Only a reading from the provider covers all of these: see the two recommendations above.

## Checks

- `sh -n` on the script and `node --check` on its embedded program: passed. The passive run made no model call. `--live-claude` was not run again: the ledger's `<!-- turn:claude -->` line makes the script refuse.
- First attempt: `sf check` **failed** in the typecheck with `TS2688: Cannot find type definition file for 'node'`, because the worktree had no `node_modules`.
- Second attempt: `npm ci --offline --ignore-scripts --no-audit --no-fund` added 21 cached packages and changed no tracked file. `npm run typecheck` then exited 0 in all seven workspaces. `sf check typecheck` was not used: it reads the run's database in the owner's state, which the brief forbids. No tests ran.
- `git status --porcelain -uall`: nothing outside this directory.

- Step 2: `sh -n` and `node --check` on the extended script: passed. `npm run typecheck` exited 0 in all seven workspaces. No test suite, `sf` command or install ran, and no `sf.sqlite` was opened.
- Step 2 API credit spent: 0 USD. One Codex turn on the subscription.
- `git status --porcelain -uall`: only `REPORT.md` and `measure.sh` in this directory.
- Step 3: `sh -n` and `node --check` on the extended script: passed. Only `--limit-evidence` was run; no live flag, app-server probe, test suite, install or `sf` command, and no `sf.sqlite` was opened. Its doc pages were downloaded without project data. API credit spent: 0 USD, no model turn.

## Ledger

| Provider | Time | Command | Elapsed | Reported usage | Allowance change |
|---|---|---|---|---|---|
| claude | 2026-12-26T21:32:56.845Z | `claude -p /usage --model haiku --output-format stream-json --verbose --safe-mode --setting-sources "" --strict-mcp-config --tools "" --no-session-persistence` | launched | unknown | unknown | <!-- turn:claude -->
| claude | 2026-12-26T21:32:58.672Z | (same launch ended) | exit 0, 1.814 s | turns 0, in 0, out 0, cost 0 USD | unknown |
| codex | 2026-12-26T21:38:45.330Z | `pi --mode json -p --no-extensions -e probe.ts --no-builtin-tools --no-tools --no-mcp --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve --offline --system-prompt "Reply with OK." --append-system-prompt "" --model openai-codex/gpt-6-luna --thinking off --no-session "Reply with OK."` | launched | unknown | unknown | <!-- turn:codex -->
| codex | 2026-12-26T21:38:46.498Z | (same launch ended) | exit 0, 1.159 s | in 99, out 5, list price 0.0000124 USD (not billed) | unknown |
