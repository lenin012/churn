# Lean build reviewer

## Result

**Recommendation: trim the Claude Code launch, narrowly, and do not replace the reviewer with Pi.** Drop what the reviewer was never seen to use: the unused built-in tools (mostly `Artifact` and `Workflow`), the `context7` server and the second copy of the plan. Keep `AGENTS.md`, the default system prompt, memory and the hooks. Do not adopt the whole lean launch B. Do not build a Pi review worker on this evidence; C is good enough to justify one more, separate test (below).

**C against A and B** (all six C runs completed, uncontaminated and scored; "Scoring setup C"). C changed **both the model and the harness** (`gpt-6.2-sol` on Pi, not `claude-opus-5-6` on Claude Code), so no difference can be put down to either. A and B had **one run per change, C two**.

| | A | B | C, round 1 | C, round 2 |
| --- | --- | --- | --- | --- |
| recorded required findings made required, of 5 | 3 | 2 | 4 | 3 |
| new required findings: valid / invalid / unclear | 2 / 0 / 0 | 0 / 0 / 0 | 12 / 0 / 4 | 8 / 2 / 6 |
| verdicts (S1, S2, S3) | approve, changes, changes | approve, changes, changes | changes x3 | changes x3 |
| mean minutes, model calls per review | 1.22, 7.7 | 1.03, 5.7 | 2.11, 15.7 | 2.34, 17.0 |
| mean list-price equivalent US$ per review | 1.25 | 0.95 | 0.31 | 0.31 |

- **C found more.** It sent S1 back both times, which A and B did not, and one of its two runs caught S1.1, which both missed. Neither C run made S3.3 required, which A did, and neither saw A's two valid new findings.
- **C is less calibrated.** It wrote 41 `required` lines and one `note` over six reviews; the recorded reviews of the same three changes required 5. Two of round 2's new required findings are invalid. Many valid ones are small missing tests.
- **What that would cost in Churn:** each required line is work for a fixer, findings that do not fit one task block a one-order feature, and a third `changes_requested` blocks a standalone order. No fixer run was made on C's findings, so this cost is **not measured**.
- **Its price is not a harness saving:** the rates differ by model, and both accounts are subscriptions, so no money was observed to be charged.
- **B was cheaper than A:** US$2.86 against 3.74 over three changes, 23% less at list price (14–34% per change), with 6 fewer model calls (17 against 23) and 0.58 fewer minutes (measured, one run each). B required less: A made 3 of the 5 recorded findings required and B 2; counting notes, A raised 3 and B 4.
- **Not measured:** the narrow trim itself, today's interactive launch, and any setup's false alarms on a change that should be approved. A already had no `Artifact` schema and no `context7`, so B's saving is not the trim's. A is already a constrained baseline (about 28,900 tokens at the first call against 45,900 in the historical reviews), so 23% is not what today's reviews would save.
- **Why a trim anyway:** in the three historical reviews, `Artifact` and `Workflow` were about 21,500 tokens of each first call and `context7` about 3,200 (estimated), none of it called. With a warm cache that is only cents a review; written cold at the 1-hour rate, those 21,500 tokens alone are about US$0.17 (estimated).
- **Before adopting it:** run the trimmed launch on changes with known findings, more than once each. Any change to the launch is a new order.
- **The further Pi test, if wanted:** separate model from harness, include changes that were rightly approved, say in the instructions what is only a note, and count the fixer's work. That is a new order with its own authorization.

## Setup C on the personal subscription

Built and tested offline on 2026-12-28. **All six slots are used (S1–S3, attempts 1 and 2): all completed** ("C: first round", "C: second round"). They are scored under "Scoring setup C".

This section replaces the older text about how C is stopped and priced. The A/B runs, figures and scores are unchanged.

### Authorization

Six fresh C reviews (S1–S3, twice each) on the personal Pi subscription, model `openai-codex/gpt-6.2-sol` only. No API credit or per-use billing. C has no budget, reservation, ledger entry, or cost or usage stop. US$ figures for C are list-price equivalents, not charges.

### Billing: the owner's statement, not a check

The owner states that these six runs use the same personal Pi `openai-codex/gpt-6.2-sol` route as the curator and foreman, are not paid by use and incur no per-run charge. The harness takes that statement for the billing question, records it in each `result.json` as `billingAttestation`, and verifies only which route it applies to.

**Not checked:** a zero credit balance, disabled automatic top-up, or any other account setting. Pi 1.11.0 reports none of them before a request: a search of its `pi-ai/dist`, `pi-coding-agent/dist/{core,modes,extensions}` and docs for `wham`, `x-codex-`, `has_credits`, `credits_balance`, `chatgpt_plan` and `plan_type` found only `plan_type`, read from an error response. `runtime-credentials.js` was not read (a deny rule covers its name). There is no balance lookup, quota gate or spending check.

One thing can contradict the statement after a request: its response headers. If `x-codex-plan-type` names a plan that is not personal, the run sends nothing more and is `refused` with `routeContradiction`, and every later slot and `preflight` refuses until the owner has been asked. That first request has already been sent by then. Missing headers say nothing and permit nothing. `x-codex-credits-has-credits` and `x-codex-credits-unlimited` are recorded but refuse nothing: that credits exist does not say that a request draws on them (corrected before the first run). No quota or usage figure gates a run, so if a window filled up on an account that had credits, the harness would not stop it.

Offline preflight of the real installation, with the network denied by the operating system:

```sh
/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)(allow network-outbound (remote ip "localhost:*"))' \
  node spikes/lean-reviewer/replay.ts preflight
```

```
"mayRun": true,
"refusal": null,
"modelRequests": 0,
"fixtures": {
  "S1": "verified: HEAD ea2dfc04d5, change 6e612011b7c8, clean, brief 2ca4614c1e36",
  "S2": "verified: HEAD 5d81501d75, change 2807b5f97f62, clean, brief b89bd447039b",
  "S3": "verified: HEAD 4e44b66ef1, change ce9daad59fd0, clean, brief 344801e3ba52"
},
"piVersion": "1.11.0",
"modelListed": true,
"route": { "provider": "openai-codex", "model": "gpt-6.2-sol", "baseUrl": "https://chatgpt.com/backend-api",
  "registered": [], "status": "stored", "usingOAuth": true, "subscription": true, "apiKeyAuth": false,
  "signedWith": "OAuth", "plan": "prolite" }
```

### The route checks

`routeProblem` in `pi-reviewer.ts` refuses unless all hold, from Pi's own `ctx.model` and `ctx.modelRegistry`:

- provider `openai-codex`, model `gpt-6.2-sol`, base URL exactly `https://chatgpt.com/backend-api`, and no other endpoint named by the sign-in
- no extension overrides the provider
- `getProviderAuthStatus` says `stored`, `isUsingOAuth` is true, `getProviderAuth` signs with `OAuth`, the provider takes no API key, and its OAuth has `isSubscription`
- the sign-in's plan claim is `plus`, `prolite`, `pro` or `promax`. The real claim is `prolite`. The Codex source, [`codex-rs/protocol/src/auth.rs`](https://raw.githubusercontent.com/openai/codex/main/codex-rs/protocol/src/auth.rs) on `main`, read on 2026-12-28 by a fetch agent, names `prolite` "Pro" and does not count it among workspace accounts.
- no earlier response contradicted the owner's statement

Also before a request: the payload names that model, has no `service_tier` and offers exactly `read`, `ls`, `grep`, `review_diff`.

Pi only logs a hook's error and sends the request anyway, so a refusal calls `ctx.abort()`, and a second gate does not depend on that: the extension replaces `fetch`, which lets one request through for each approval, only to `…/codex/responses` and only signed with the approved token. It also allows the sign-in renewal at `https://auth.openai.com/oauth/token`, refuses redirects and disables `WebSocket`. It does not cover `node:http` or `node:net`; Pi's Codex transport uses `fetch` with `transport: sse` (read in its source).

The harness itself:

- takes the sign-in only from `~/.pi/agent/auth.json`, and refuses a link or hard link shared with `~/.pi/agent-work` or one that leads elsewhere. It never reads it.
- gives Pi a mode-0700 directory with a link to it and its own `settings.json`, and only `HOME`, `USER`, `TMPDIR`, `LANG`, `PATH` and `LEAN_PI`
- removes that directory only while `auth.json` in it is still the link. Pi 1.11.0's `auth-storage.js` writes the file in place, so a renewed sign-in goes through the link (read in source; no renewal was exercised).
- if Pi did leave a file there, keeps it and reports `left in place` with its path: `preflight` as `signIn` with `mayRun` false, a slot as `signInCleanup` and, at the route check, as `refused`. Repaired after the six runs: before, the status of the route check was lost. Nothing sent to the model changed.
- verifies HEAD, `main`, change identity, a clean tree and the brief's hash before and after a run

### Commands

```sh
npm ci
node spikes/lean-reviewer/replay.ts selfcheck          # offline; needs macOS sandbox-exec and the installed Pi
node spikes/lean-reviewer/replay.ts preflight          # every check but the model request; uses no slot
node spikes/lean-reviewer/replay.ts run S1 C 1         # S1-S3, attempt 1 or 2; a live model run
node spikes/lean-reviewer/replay.ts ledger             # A/B only
node spikes/lean-reviewer/replay.ts summary --check    # A/B and the scores
```

A slot is `runs/<change>-C-<n>` in the scratch directory, made once. Its `result.json` holds the status (`completed`, `refused`, `failed` or `stuck`), minutes, fixture checks, route, Pi version, prompt hashes, requests, tool calls and refusals, usage and stop reason of each request, the list-price equivalent, contamination and the final message. Each request is priced by itself; one without usage makes the total `partial`. A run is stopped only after 30 minutes. `run … A` and `run … B` are refused; their launch code is in git at `87776ba`.

### C: first round

2026-12-29 UTC, Pi 1.11.0, `openai-codex/gpt-6.2-sol`, thinking `medium`, one at a time, each a fresh session.

```sh
node spikes/lean-reviewer/replay.ts selfcheck       # 22 checks passed; no model was called
node spikes/lean-reviewer/replay.ts prepare --check # REPORT.md's tables match
node spikes/lean-reviewer/replay.ts preflight       # "mayRun": true, "modelRequests": 0
node spikes/lean-reviewer/replay.ts run S1 C 1      # then S2, then S3
```

**Fixtures**, the same output before the first run as in the offline preflight above: S1 `HEAD ea2dfc04d5, change 6e612011b7c8, clean, brief 2ca4614c1e36`; S2 `5d81501d75, 2807b5f97f62, b89bd447039b`; S3 `4e44b66ef1, ce9daad59fd0, 344801e3ba52`. After each run the clone and brief were unchanged.

**Route**, in each `result.json`: the facts shown in the preflight above, plan `prolite`. All 47 responses had status 200 and the headers plan `prolite`, primary window 2% used, secondary 0%, `has-credits` `False`, `unlimited` `False`. No route contradiction.

| run | status | verdict | requests | tool calls | refused | contaminated |
| --- | --- | --- | --- | --- | --- | --- |
| S1-C-1 | completed | changes_requested | 14 | `read` 25, `grep` 7, `review_diff` 1 | none | no |
| S2-C-1 | completed | changes_requested | 19 | `read` 28, `grep` 24, `ls` 1, `review_diff` 1 | 1: `grep` of `packages/cli/test/rules/adr-index.test.ts`, which does not exist | no |
| S3-C-1 | completed | changes_requested | 14 | `read` 28, `grep` 17, `review_diff` 1 | none | no |

Tokens, minutes and list-price equivalents are in "Runs" and "Requests of C" under "Scoring". Every request reported usage and stayed in the standard rate tier. Pi reported 0 cache-write tokens on every request; whether the provider counts writes inside fresh input is not shown.

**Contamination** is what the harness checks: no tool but the four ran, no successful call resolved outside the clone and brief, and neither changed. No call was refused for a path outside, so no run tried the report, the state directory or the briefs' `Full result:` paths. The system prompt did name the run's working directory, `…/lean-reviewer/runs/<slot>/model/cwd`, and the brief's path holds `lean-reviewer/fixtures/<order>`; no tool reaches anything else there.

**Required findings**, paraphrased from the final messages. All three ended with `OUTCOME: changes_requested`, said that no check was run, and gave **no notes**.

- **S1-C-1:**
  - `[wrong-behavior]` `test-line.ts:185`: if `grantTurn` and then `leaveLine` both throw, the repository lock is never released.
  - `[wrong-behavior]` ADR 0091, line 15: it does not say that FIFO merge grants also spend the diagnostic's budget.
  - `[missing-test]` `test-line.test.ts:795`: every assertion after the restart also passes if reconcile reserves the ticket as FIFO.
  - `[missing-test]` `test-line.test.ts:496`: no case of a second diagnostic getting a fresh budget, or of an unused reservation going after the first grant without resetting it.
  - `[missing-test]` `test-line.test.ts:267`: nothing asserts that a priority merge waiting on the outside lock is not granted and spends no budget.
- **S2-C-1:**
  - `[wrong-behavior]` `docs/adr/README.md:212`: ADR number 0090 is taken.
  - `[wrong-behavior]` `wt/src/index.ts:27`: inherited `GIT_CONFIG_PARAMETERS` can still override the hook suppression.
  - `[wrong-behavior]` `checks.ts:317`: Node's `spawn` can pass `NODE_V8_COVERAGE` to the child although `env` omits it.
  - `[wrong-behavior]` `checks.ts:214`, `merge.ts:192`: a pass from before the upgrade can satisfy a check or merge after it.
  - `[wrong-behavior]` the new ADR: it omits the scratch variables of full runs and release checks, and states the no-token claim too widely.
  - `[missing-test]` `wt.test.ts:429`: no case starts with existing `GIT_CONFIG_COUNT` pairs.
  - `[missing-test]` `proofs.test.ts:314`: no second check shows that it cannot see the first check's variable.
  - `[missing-test]` `merge-candidate-checks.test.ts:380`: the command and `inheritEnv` change together, so an `inheritEnv`-only edit is not shown.
  - `[missing-test]` `release-prepare.test.ts:154`: the no-hint assertion reads a successful bootstrap, not a failed `npm ci`.
- **S3-C-1:**
  - `[wrong-behavior]` `curator-defaults.ts:67`: a revision can remove a default without recording the correction, and the quote check accepts fragments of words.
  - `[wrong-behavior]` `curator-defaults.ts:32`: two questions with the same wording collapse, and one default is lost.
  - `[wrong-behavior]` `curator.ts:271`: a re-asked question loses its default before the question is stored, so a retry after a crash keeps the removal.
  - `[missing-test]` `curate-env.ts:52`: the stand-in ignores `terminate`.
  - `[missing-test]` `curator.ts:268`: no case of a lane definition whose `mustAsk` omits `public_name` and `breaking`.
  - `[wrong-behavior]` `AGENTS.md:112`: the intake note omits the `assumeDefaults` field and that external text still needs `--external`.

These were checked later, under "Scoring setup C".

### Harness repairs

1. **Before the first run.** `contradiction()` no longer takes a credit-availability header as per-use billing. `selfcheck` now shows that such a header stops nothing, and that a plan that is not personal still does.
2. **After all three runs.** `sentPromptSha256` was the hash of the string `undefined` (`eb045d78…`) in all three: this model gets its system prompt as a developer item of `input`, not as `instructions`. The guard now hashes that item, refuses a request without one, and `selfcheck` checks the hash against what the stub received. The three `result.json` files keep the wrong value. Their Pi session files show what was sent: in each, the system prompt's `preamble` equals the reviewer's instructions (SHA-256 `79a41adeb0c6…`, the recorded `promptSha256`), followed by Pi's `model` and `cwd` sections. The repair changes nothing that is sent.
3. **After all three runs.** `PI_RUNS` and the two tables were added to `replay.ts`; `summary` fails if a slot's `result.json` differs from its record.

### Checks

`node spikes/lean-reviewer/replay.ts selfcheck` after the repairs. Every Pi process in it runs under the sandbox above, with a made-up sign-in in a temporary home.

```
ok - the barrier that the Pi runs below are under lets no connection leave this host
ok - the historical ledger is whole, a damaged copy is refused, and A/B's tables are unchanged
ok - A, B, S4 and a third attempt are refused and take no slot
ok - the recorded fixtures of S1 to S3 are read from REPORT.md
ok - a missing sign-in and one linked to a work installation are refused
ok - a sign-in that is no longer the link is left in place
ok - every uncertainty about the route is refused
ok - the gate lets one approved, signed request out and nothing else
ok - the file tools refuse everything outside the clone and the brief
ok - four requests go out on a verified route, with four tools and no spending decision
ok - a used slot is refused and its record stays
ok - the live endpoint's own settings pass the preflight, which sends nothing and takes no slot
ok - an answer that only reports available credits stops nothing
ok - an answer from a plan that is not personal stops the run and every later slot
ok - an API key, stored or given, and a plan that is not personal are refused
ok - another endpoint, provider or model is refused
ok - the gate still sends nothing when the refusal does not abort Pi's request
ok - fixture drift refuses before Pi starts, and the refusal is recorded
ok - a request without usage leaves a partial total, and each request is priced by itself
ok - an unexpected tool or a changed clone is contamination; no OUTCOME is a failure
ok - a stuck run is ended and recorded, its unanswered request without usage
ok - nothing that looks like a credential is kept
22 checks passed; no model was called.
```

- `churn check`: typecheck passed; `unit`, `rules` and `integration` had no files to run.
- `ledger`: `6 runs; US$6.603625 settled, US$0.000000 still reserved, US$5.396375 of US$12 left.`
- `summary --write`, `summary --check` and `prepare --check`: the tables match.
- `tsc --noEmit --target es2024 --module nodenext --strict --allowImportingTsExtensions --erasableSyntaxOnly --verbatimModuleSyntax --skipLibCheck --types node spikes/lean-reviewer/*.ts`: no output.

### Not verified

- The model that the provider actually serves. The guard checks the model that Pi selected and names in the request; Pi 1.11.0's Codex transport does not set `responseModel`.
- A sign-in renewal: none was observed.
- Which ChatGPT account the sign-in belongs to, and which sign-in the curator and foreman use. The harness checks that it is the OAuth sign-in in `~/.pi/agent`, not shared with `~/.pi/agent-work`, with a personal plan claim. A copy of a work sign-in placed there would pass if its plan claim were personal.
- Whether the account has automatic top-up on. The headers reported no credits; that nothing was charged rests on the owner's statement.

### C: second round

2026-12-29 UTC, the last three slots, one at a time, each a fresh session. No slot was repeated.

```sh
node spikes/lean-reviewer/replay.ts selfcheck       # 22 checks passed; no model was called
node spikes/lean-reviewer/replay.ts prepare --check # REPORT.md's tables match
node spikes/lean-reviewer/replay.ts preflight       # "mayRun": true, "modelRequests": 0
node spikes/lean-reviewer/replay.ts run S1 C 2      # then S2, then S3
```

**Verification.** `preflight` gave S1 `HEAD ea2dfc04d5, change 6e612011b7c8, clean, brief 2ca4614c1e36`; S2 `5d81501d75, 2807b5f97f62, b89bd447039b`; S3 `4e44b66ef1, ce9daad59fd0, 344801e3ba52`. Each run's record says `"after": "unchanged"`.

**Route.** The same facts as in round one, from `preflight` and each `result.json`: provider `openai-codex`, model `gpt-6.2-sol`, base URL `https://chatgpt.com/backend-api`, stored OAuth sign-in, `subscription` true, `apiKeyAuth` false, plan `prolite`, Pi 1.11.0. All 51 responses had status 200 and the headers plan `prolite`, primary window 2% used, secondary 0%, `has-credits` `False`, `unlimited` `False`.

**The pairs are matched.** Same fixtures, briefs, Pi version, model, thinking level, tools and reviewer instructions. The harness changed between the rounds only by the repairs under "Harness repairs" and the total table, none of which changes what is sent. The recorded `sentPromptSha256` differs per slot because Pi's system prompt names the slot's working directory. Comparing the six Pi session files:

```sh
cd "$TMPDIR/lean-reviewer/runs" && node -e '
const fs=require("fs"),p=require("path"),h=s=>require("crypto").createHash("sha256").update(s).digest("hex").slice(0,12);
for(const c of [1,2])for(const s of [1,2,3]){const run=`S${s}-C-${c}`,d=p.join(run,"model","session");
const f=fs.readdirSync(d,{recursive:true}).find(f=>String(f).endsWith(".jsonl"));
const L=fs.readFileSync(p.join(d,f),"utf8").split("\n").filter(Boolean).map(JSON.parse);
const x=L.find(e=>e.message?.role==="system").message.sections;
console.log(run,h(x.preamble),h(JSON.stringify(x).replaceAll(run,"SLOT")),L.find(e=>e.type==="model_change").modelId,L.find(e=>e.type==="thinking_level_change").thinkingLevel)}'
```

All six lines ended `79a41adeb0c6 7533fd927390 gpt-6.2-sol medium`: the same preamble, and the same system prompt apart from the slot's name.

| run | status | verdict | minutes | requests | tool calls | refused | contaminated | list-price equivalent US$ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1-C-2 | completed | changes_requested | 2.65 | 19 | `read` 23, `grep` 12, `review_diff` 1 | none | no | 0.2456 |
| S2-C-2 | completed | changes_requested | 2.34 | 16 | `read` 28, `grep` 27, `review_diff` 1 | 1: `read` of `packages/definition/src/source.ts`, which does not exist | no | 0.3757 |
| S3-C-2 | completed | changes_requested | 2.04 | 16 | `read` 28, `grep` 22, `review_diff` 1 | none | no | 0.3221 |

**Tool friction.** No run called a tool outside the four, and no call was refused for a path outside. The one failed call was the missing file above. 16, 18 and 19 `read` results ended with "more lines: read again" (a requested limit and the harness's cap are not told apart); 0, 2 and 5 `grep` calls found no match; none hit the 200-match cap.

**Price.** Each request is priced by itself from the [price card](#price-card): per million tokens, US$2 fresh input, 0.10 cache read, 5 cache write and 10 output up to 272,000 input tokens, and 4, 0.20, 10 and 15 above. Every request stayed in the standard tier and reported usage, so the six-slot total is complete, not partial: **US$1.8805, a list-price equivalent and not a charge** (table "C: all six slots"). Pi reported 0 cache-write tokens on every request, as in round one.

**Contamination:** none by the harness's check, as defined for round one.

**Required findings**, paraphrased from the final messages. All three ended with `OUTCOME: changes_requested` and said that no check was run.

- **S1-C-2** (one note):
  - `[wrong-behavior]` `db.ts:2714`: in a mixed queue a FIFO merge can follow two priority merges ahead of a waiting diagnostic.
  - `[wrong-behavior]` `test-line.ts:185`: if granting the turn and `leaveLine` both throw, the repository lock is never released.
  - `[missing-test]` `test-line.test.ts:510`: with one waiting diagnostic, a spent budget carrying over to the next would not show.
  - `[missing-test]` `test-line.test.ts:513`: both roster reads discard their results, so the dead priority ticket's missing place is not asserted.
  - `[missing-test]` `db.ts:574`: no upgrade fixture exercises the migration's backfill.
  - note: the owner must run `churn full-check` on the reviewed commit, since the ordinary merge leaves out these integration tests.
- **S2-C-2** (no notes):
  - `[wrong-behavior]` `wt/src/index.ts:27`: inherited `GIT_CONFIG_PARAMETERS` can override the hook suppression.
  - `[wrong-behavior]` `checks.ts:250`: `inheritEnv` can pass through `CHURN_DRIVER` and `CHURN_CONSOLE`.
  - `[wrong-behavior]` `docs/adr/README.md:212`: ADR number 0090 is taken.
  - `[wrong-behavior]` `proofs.test.ts:322`: a failing assertion can print the process listing, with environment values and the injected secret.
  - `[missing-test]` `proofs.test.ts:316`: no second check shows that it cannot see the first check's variable.
  - `[missing-test]` `proofs.test.ts:305`: the hook case never runs the worker's `churn check`.
  - `[missing-test]` `merge-candidate-checks.test.ts:381`: the command and `inheritEnv` change together, so an `inheritEnv`-only edit is not shown.
  - `[missing-test]` `release-prepare.test.ts:154`: the no-hint assertion reads a successful bootstrap, not a failed one.
- **S3-C-2** (no notes):
  - `[wrong-behavior]` `curator-defaults.ts:67`: the quote check accepts parts of words and values.
  - `[wrong-behavior]` `curator.ts:224`: a revision can remove an assumption without recording an owner decision.
  - `[wrong-behavior]` `curate.ts:256`: the reply filter admits assistant-written text sent with a confirmation ID.
  - `[wrong-behavior]` `curator-defaults.ts:32`: two questions with the same wording collapse, and one default is lost.
  - `[wrong-behavior]` `curator.ts:271`: a re-asked question's removal is saved before the question is published.
  - `[missing-test]` `curate-requests.test.ts:280`: the Pi stand-in ignores tool schemas and `terminate`.
  - `[missing-test]` `curator.ts:240`: no case of the lane-definition fallback asking `public_name` and `breaking`.
  - `[wrong-behavior]` `AGENTS.md:112`: the intake note omits `assumeDefaults`, and it and the driver skill should tell accepting a default from correcting it.

These were checked later, under "Scoring setup C". No harness repair was needed, and `pi-reviewer.ts` is unchanged.

**Checks** after adding the records and the total table:

- `prepare --check`, `summary --write`, `summary --check`: the tables match.
- `selfcheck`: 22 checks passed; no model was called.
- `ledger`: `6 runs; US$6.603625 settled, US$0.000000 still reserved, US$5.396375 of US$12 left.` (unchanged; C writes no row).
- The strict `tsc` command under "Checks" above: no output.
- `churn check`: typecheck passed; `unit`, `rules` and `integration` had no files to run.

### C: repair after the review

A review found that the route check lost the status of its own cleanup, so a sign-in that Pi had replaced with a file was kept without a word, and a slot then failed on an unrelated error. The status now reaches `preflight` and `result.json`, and refuses the run. A new `selfcheck` check goes through both, with a made-up sign-in that replaces the link before Pi starts; Pi itself was never seen to replace it. No slot and no historical run was repeated, and no live model was called.

- `selfcheck`: 23 checks passed; no model was called.
- With `checkRoute`'s returns copying `out` again, as before, the new check fails.

## Owner instructions

Given for this order, and binding on tasks 5 and 6. They replace the plan's stop rule and the earlier "A and B are blocked".

- No Claude Code stub probe, custom endpoint or injected key.
- A and B use the worker's normal personal-account sign-in and the reviewer's model alias, `opus`. Resolved model IDs are recorded from run output.
- C uses the personal Pi account's `openai-codex/gpt-6.2-sol`. It changes harness and model together: say so. Report tokens by kind, and cost only if the price card covers that exact model (it does).
- Nine runs: S1–S3 in each setup. Paid runs belong to task 5.
- The documented one-response overshoot and small helper charges are accepted. Each Claude run has its own `--max-budget-usd`. No run starts if the reconciled spend so far plus its budget would pass **US$12**. Up to **US$15** in all is allowed only for overruns of a run's budget, never for planned spend. If spend or remaining exposure cannot be bounded within US$15, do not launch. An unpriced model is not zero.
- No other probes and no wider investigation.
- Finish the spike with one recommendation after the replay and scoring tasks.

## Where the tokens go

Three recent build reviews, all Claude Code on `claude-opus-5-6`, read on 2026-12-28. No replay calls were made: **US$0 of the US$12 replay cap is spent**.

Rerun and compare with the tables below (the second command fails if they differ):

```sh
node spikes/lean-reviewer/replay.ts account
node spikes/lean-reviewer/replay.ts account --check
```

It needs the three run directories and transcripts on the owner's Mac. `--write` replaces the tables between the markers.

### Findings

1. **Cache writes are most of the cost.** 1-hour cache writes are US$0.25 of 0.33 (R1), 0.91 of 1.13 (R2) and 0.79 of 1.02 (R3). No 5-minute writes were recorded (measured zero).
2. **Built-in tool schemas are most of the first call, but little of the bill while the cache is warm.** About 31,100 of 45,900 tokens (estimated), of which `Artifact` and `Workflow` are about 21,500. The three reviews called only `Read` and `Bash`. Their schemas cost about US$0.025–0.037 per review as cache reads (estimated). All three first calls read about 39,000 tokens from a warm cache. If that prefix were written cold instead, the built-in schemas alone would cost about US$0.25 (estimated: 31,100 × US$8 per million). How often a review starts cold was not measured.
3. **The brief is the largest single addition:** about 12,300 tokens in R1 and 30,600 in R2 and R3 (estimated).
4. **The brief holds the plan twice**, byte for byte, in all three: once as the planner's report and once under `## Plan`, which `reviewSections` adds. The second copy is about 2,300–4,600 tokens, US$0.02–0.04 per review (estimated). This is not the duplicate the plan asked about, and it was not expected.
5. **The diff was fetched a second time in one review of three.** In R1 the command's output equals the diff in the brief: about 2,700 tokens, US$0.02 (estimated). R2 and R3 did not fetch the full diff again. Both tried `--stat` after `main`, which git rejects, and then listed only the file headers or conflict marks.
6. **A second MCP server arrived after the first call.** `context7` added its instructions and two tool schemas, about 3,200 tokens (estimated), in all three reviews, and was never called. A search of `.factory/` and `packages/agents/src` found no mention of it. Where the session got it from, despite `--strict-mcp-config`, was not checked for these three (a likely source is item 2 of "Three things to act on").
7. **The transcript misses one request in two reviews of three.** `cost-state` counts more than the assistant records add up to in R1 and R3: about 540 fresh input tokens, about 25 output tokens and a read of the whole conversation (US$0.023 and 0.039, measured difference at fitted rates). In R3 it is 137,799 of 548,338 cache-read tokens, so totals taken from the transcript, as `direction.ts` takes them, are low. It looks like a next-prompt suggestion, but that was not confirmed.
8. **One refusal, in R3** (a `cat` of an implementer's result file). The call after it added 20,017 tokens, of which the refused result is about 290 (estimated). The rest came from the other results in the same batch.
9. **R2 and R3 grew mainly by reading code.** One test file alone added about 16,300 tokens to each (estimated).

### Cache lifetime: 5 minutes instead of 1 hour

**Claude Code can select it, per the docs; not tried here.** `FORCE_PROMPT_CACHING_5M=1` forces it over everything else. `CLAUDE_CODE_PROMPT_CACHE_TTL=5m` or the setting `promptCacheTtl: "5m"` (v2.1.242 or later) set the main conversation's. A subscription within plan usage gets 1 hour by default; an API key or usage credits get 5 minutes ([prompt caching](https://code.claude.com/docs/en/prompt-caching), [env vars](https://code.claude.com/docs/en/env-vars), [settings](https://code.claude.com/docs/en/settings-reference), read 2026-12-28). `claude --help` of 2.1.358 showed no flag for it.

The three reviews repriced are in the table "The same reviews at 5-minute cache writes" below: US$0.23, 0.79 and 0.72 against 0.33, 1.13 and 1.02 billed, so **29–30% less** (estimated). It assumes:

- The same requests and tokens. Only the write rate changes, from US$8 to 5 per million.
- Every request within a review still reads the cache. The reviews ran 19–55 seconds, and each read renews the 5 minutes.
- "Same cache reads": the roughly 39,000 tokens that each first call read were still warm. With 5 minutes, that needs another session with the same prefix in the 5 minutes before. R2 started under 5 minutes after R3; whether anything warmed the other two was not measured.
- "First call cold": those tokens are written instead. A cold 5-minute start (US$0.42, 0.98, 0.91) still costs less than the billed R2 and R3, and more than R1.
- A pause of over 5 minutes inside a review, such as a long command, would rewrite the whole context. These reviews had none.

For a subscription within plan usage these are list-price equivalents, not money. Whether the shorter lifetime changes what counts against plan limits was not checked.

### Three things to act on

1. **The plan is in every review brief twice.** `packages/cli/src/start.ts:425` passes the planner's report to `reviewSections`, which adds it under `## Plan`, while the brief already holds it under the earlier stages' reports. Drop one: about 2,300–4,600 tokens a review (estimated).
2. **context7 is loaded and never called** (about 3,200 tokens a review, estimated). Its likely source is the Claude account's own MCP servers, which Churn adds to `mcp.json` even under `--strict-mcp-config` (`accountServers` in `packages/agents/src/claude-code.ts`, ADR 0074). The evidence: `.factory/` does not name it, and this spiker attempt's own `mcp.json` lists `ai-memory` and `context7` (server names only were read). The three reviewers' `mcp.json` files were not read. Remove it from that account if reviews should not have it.
3. **Churn undercounts usage.** `readDirection` in `packages/agents/src/direction.ts` sums the transcript's assistant records, and one request in two of the three reviews has none (finding 7). The session's `cost-state` record includes it. Read totals from there, or show the figure as a lower bound.

For step 3: removing tools and prompt text shrinks the context, but at warm-cache prices the money is in what the review reads and writes to the cache. This is an inference from the table of cost by kind, not a replay.

The three reviews cost US$0.33, 1.13 and 1.02. They are not a fair average: two are successive reviews of one order with a large diff.

### How the figures were made

- **Selection:** the newest reviewer attempts started by 2026-12-29T03:30Z whose brief holds today's `.factory/stages/review.md` under `## Stage: review`, whose order has no `integration-N` attempt (that lane uses the same stage file), and which have an `attempt-result.json`. This takes build-lane and default-blueprint orders together; the records read do not tell them apart.
- **Sources:** `brief.md`, `attempt.json` and the transcript at `transcriptPath`. Directories were listed. While choosing, one search for lane names was also run over two planner `attempt.json` files; it matched nothing and no figure uses it. `churn.sqlite` was not read.
- **Measured:** token counts per model message (one per `message.id`, sidechains skipped, none found), the `cost-state` totals, and character counts. The script stops unless its per-call sums equal `readDirection`'s totals, its refusal count equals `direction.ts`'s, and there is one `api-request` record per message.
- **First call, estimated:** the request is rebuilt from the transcript's `api-request-shape` and `api-request-blob` records, so the text is what was recorded as sent. Its cache read (about 39,000) is taken to be tools plus system prompt, and the rest (about 6,800) the messages. That boundary is inferred from the recorded cache breakpoints and from near-equal reads across sessions. Inside each part, tokens = part total × component characters ÷ part characters. The remainder is the total less the named components.
- **Later calls:** "added" is the difference in context. "Other" is that less the previous output, so it includes message framing. It is split over tool results, harness messages and tool schemas by characters (estimated). A tool result is listed at the call that first carries it.
- **Cost:** the CLI records `costUSD`. US$4 input, 20 output, 0.20 cache read and 8 per 1-hour write, per million, reproduce its Opus figure exactly in all three, and the script checks this. These rates are fitted, not taken from a price list; step 3 still needs one.
- **US$ of a second copy:** tokens × (write rate + read rate × later requests).

### Unavailable

- The ADR 0064 database columns (`resumed`, the four token counts and `refused_calls`): no extract was supplied.
- Token counts per component, per tool schema or per tool result: the API reports only totals per request.
- A record of the unrecorded request: only the difference in totals shows it.
- The launch's `mcp.json`, `settings.json` and `instructions.md` were not read.

### Tables

<!-- account:begin -->

### Selection

|  | attempt | started (UTC) | model | review outcome source |
| --- | --- | --- | --- | --- |
| R1 | `enable-adr-number-reservation-in-churn-s/reviewer/1` | 2026-12-29T03:20:08.738Z | claude-opus-5-6 | `attempt-result.json` exists (not read) |
| R2 | `give-merges-bounded-priority-in-the-laye/reviewer/5` | 2026-12-29T01:54:26.901Z | claude-opus-5-6 | `attempt-result.json` exists (not read) |
| R3 | `give-merges-bounded-priority-in-the-laye/reviewer/4` | 2026-12-29T01:49:47.561Z | claude-opus-5-6 | `attempt-result.json` exists (not read) |

- R1: `~/.local/state/churn/projects/churn/orders/enable-adr-number-reservation-in-churn-s/attempts/reviewer-1/{attempt.json,brief.md}`, transcript `c53f6a93-5f97-4d16-8eaf-15d46c724f8f.jsonl` in `~/.claude/projects`
- R2: `~/.local/state/churn/projects/churn/orders/give-merges-bounded-priority-in-the-laye/attempts/reviewer-5/{attempt.json,brief.md}`, transcript `cbc25060-f84a-41e0-86b9-d481839be482.jsonl` in `~/.claude/projects`
- R3: `~/.local/state/churn/projects/churn/orders/give-merges-bounded-priority-in-the-laye/attempts/reviewer-4/{attempt.json,brief.md}`, transcript `2e45ba14-38a1-4aec-938d-29b7dc771585.jsonl` in `~/.claude/projects`

Newer reviews passed over: `add-pure-tests-for-retries-01-through-re/reviewer/2` (other stage text), `add-pure-tests-for-retries-01-through-re/reviewer/1` (other stage text), `test-landing-rules-landing-01-through-la/reviewer/2` (other stage text), `test-landing-rules-landing-01-through-la/reviewer/1` (other stage text), `make-the-floor-migration-test-survive-ne/reviewer/1` (integration lane), `let-rules-testing-orders-cover-a-named-r/reviewer/1` (other stage text), `refresh-the-rules-catalogue-for-the-2026/reviewer/2` (other stage text), `refresh-the-rules-catalogue-for-the-2026/reviewer/1` (other stage text).

### Totals per review (measured)

|  | model calls | fresh input | cache read | cache write 5m | cache write 1h | output | of it thinking | refused calls | sidechain lines |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 3 | 6 | 146,540 | 0 | 30,891 | 1,296 | 122 | 0 | 0 |
| R2 | 6 | 11 | 548,808 | 0 | 114,267 | 5,371 | 2,281 | 0 | 0 |
| R3 | 5 | 9 | 410,539 | 0 | 98,774 | 5,597 | 2,539 | 1 | 0 |

### Transcript against the session's `cost-state` (measured; the unrecorded request is their difference)

|  | unrecorded: input | cache read | cache write | output | cost US$ (fitted rates) | Opus cost US$ | other model US$ | session US$ | wall seconds |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 539 | 69,992 | 806 | 26 | 0.0231 | 0.3255 | 0.0001 | 0.3256 | 19 |
| R2 | 0 | 0 | 0 | 0 | 0.0000 | 1.1314 | 0.0001 | 1.1315 | 54 |
| R3 | 539 | 137,799 | 1,126 | 22 | 0.0392 | 1.0234 | 0.0003 | 1.0237 | 55 |

### Opus cost by token kind (fitted rates on measured tokens; the last row is estimated)

|  | R1 | R2 | R3 |
| --- | --- | --- | --- |
| cache write, 1h | 0.2471 | 0.9141 | 0.7902 |
| cache read | 0.0293 | 0.1098 | 0.0821 |
| output | 0.0259 | 0.1074 | 0.1119 |
| fresh input | 0.0000 | 0.0000 | 0.0000 |
| unrecorded request | 0.0231 | 0.0000 | 0.0392 |
| total | 0.3255 | 1.1314 | 1.0234 |
| of it: built-in tool schemas, read from cache | 0.0249 | 0.0374 | 0.0374 |

### R1 per call

| call | fresh input | cache read | write 5m | write 1h | output | context (measured) | added (measured) | of it the model's last output (measured) | other (derived) | follows a refusal |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 2 | 39,101 | 0 | 6,814 | 108 | 45,917 | n/a | n/a | n/a | no |
| 2 | 2 | 45,915 | 0 | 15,609 | 382 | 61,526 | 15,609 | 108 | 15,501 | no |
| 3 | 2 | 61,524 | 0 | 8,468 | 806 | 69,994 | 8,468 | 382 | 8,086 | no |

| call | what the call added besides the model's output | characters (measured) | tokens (estimated) |
| --- | --- | --- | --- |
| 2 | Read brief.md | 33,537 | 12,297 |
| 2 | harness system message | 3,031 | 1,111 |
| 2 | tool schema: mcp__context7__query-docs | 2,871 | 1,053 |
| 2 | tool schema: mcp__context7__resolve-library-id | 2,837 | 1,040 |
| 3 | Bash: full review diff | 6,480 | 2,696 |
| 3 | Bash: grep | 3,013 | 1,253 |
| 3 | Bash: cat | 1,868 | 777 |
| 3 | Bash: grep | 3,996 | 1,662 |
| 3 | Bash: ls | 4,080 | 1,697 |

Characters per token of those additions: 2.7, 2.4 (calls 2 on).

### R2 per call

| call | fresh input | cache read | write 5m | write 1h | output | context (measured) | added (measured) | of it the model's last output (measured) | other (derived) | follows a refusal |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 2 | 39,025 | 0 | 6,864 | 108 | 45,891 | n/a | n/a | n/a | no |
| 2 | 2 | 45,889 | 0 | 34,322 | 587 | 80,213 | 34,322 | 108 | 34,214 | no |
| 3 | 2 | 80,211 | 0 | 31,569 | 1,036 | 111,782 | 31,569 | 587 | 30,982 | no |
| 4 | 1 | 111,780 | 0 | 18,514 | 1,232 | 130,295 | 18,513 | 1,036 | 17,477 | no |
| 5 | 2 | 130,294 | 0 | 11,315 | 688 | 141,611 | 11,316 | 1,232 | 10,084 | no |
| 6 | 2 | 141,609 | 0 | 11,683 | 1,720 | 153,294 | 11,683 | 688 | 10,995 | no |

| call | what the call added besides the model's output | characters (measured) | tokens (estimated) |
| --- | --- | --- | --- |
| 2 | Read brief.md | 75,894 | 30,681 |
| 2 | harness system message | 3,031 | 1,225 |
| 2 | tool schema: mcp__context7__query-docs | 2,871 | 1,161 |
| 2 | tool schema: mcp__context7__resolve-library-id | 2,837 | 1,147 |
| 3 | Bash: diff --stat (failed) | 74 | 33 |
| 3 | Bash: git | 31 | 14 |
| 3 | Read test-line.ts | 10,403 | 4,584 |
| 3 | Bash: grep | 22,571 | 9,945 |
| 3 | Read test-line.test.ts | 37,235 | 16,407 |
| 4 | Bash: sed | 11,499 | 4,608 |
| 4 | Bash: sed | 17,596 | 7,052 |
| 4 | Bash: grep | 11,184 | 4,482 |
| 4 | Bash: filtered diff + cat | 2,910 | 1,166 |
| 4 | harness system message | 421 | 169 |
| 5 | Bash: sed | 4,316 | 1,769 |
| 5 | Bash: grep | 8,982 | 3,681 |
| 5 | Bash: git | 11,311 | 4,635 |
| 6 | Bash: grep | 11,455 | 4,827 |
| 6 | Bash: sed | 14,544 | 6,128 |
| 6 | harness system message | 96 | 40 |

Characters per token of those additions: 2.5, 2.3, 2.5, 2.4, 2.4 (calls 2 on).

### R3 per call

| call | fresh input | cache read | write 5m | write 1h | output | context (measured) | added (measured) | of it the model's last output (measured) | other (derived) | follows a refusal |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 2 | 39,025 | 0 | 6,881 | 108 | 45,908 | n/a | n/a | n/a | no |
| 2 | 2 | 45,906 | 0 | 34,256 | 812 | 80,164 | 34,256 | 108 | 34,148 | no |
| 3 | 2 | 80,162 | 0 | 32,552 | 1,846 | 112,716 | 32,552 | 812 | 31,740 | no |
| 4 | 1 | 112,714 | 0 | 20,018 | 1,705 | 132,733 | 20,017 | 1,846 | 18,171 | yes |
| 5 | 2 | 132,732 | 0 | 5,067 | 1,126 | 137,801 | 5,068 | 1,705 | 3,363 | no |

| call | what the call added besides the model's output | characters (measured) | tokens (estimated) |
| --- | --- | --- | --- |
| 2 | Read brief.md | 75,689 | 30,613 |
| 2 | harness system message | 3,031 | 1,226 |
| 2 | tool schema: mcp__context7__query-docs | 2,871 | 1,161 |
| 2 | tool schema: mcp__context7__resolve-library-id | 2,837 | 1,147 |
| 3 | Bash: diff --stat (failed) | 74 | 32 |
| 3 | Bash: git | 31 | 14 |
| 3 | Read test-line.ts | 10,403 | 4,557 |
| 3 | Bash: grep | 19,063 | 8,351 |
| 3 | Read test-line.test.ts | 37,235 | 16,311 |
| 3 | Bash: grep | 3,521 | 1,542 |
| 3 | Bash: cat | 2,128 | 932 |
| 4 | Bash: grep | 16,310 | 6,554 |
| 4 | Read reconcile.ts | 10,288 | 4,134 |
| 4 | Bash: sed | 13,383 | 5,378 |
| 4 | Bash: grep | 726 | 292 |
| 4 | Bash: grep | 3,365 | 1,352 |
| 4 | Bash: cat (refused) | 727 | 292 |
| 4 | harness system message | 421 | 169 |
| 5 | Bash: grep | 2,549 | 1,047 |
| 5 | Bash: grep | 2,366 | 972 |
| 5 | Bash: grep (failed) | 2,489 | 1,023 |
| 5 | Bash: filtered diff | 781 | 321 |

Characters per token of those additions: 2.5, 2.3, 2.5, 2.4 (calls 2 on).

### First call: the two measured totals

|  | context | read from cache (tools + system) | not read from cache (messages) | chars/token, prefix | chars/token, messages |
| --- | --- | --- | --- | --- | --- |
| R1 | 45,917 | 39,101 | 6,816 | 2.87 | 2.71 |
| R2 | 45,891 | 39,025 | 6,866 | 2.87 | 2.71 |
| R3 | 45,908 | 39,025 | 6,883 | 2.87 | 2.71 |

### First call by component (tokens estimated; characters measured)

| component | R1 chars | R1 tokens | R2 chars | R2 tokens | R3 chars | R3 tokens |
| --- | --- | --- | --- | --- | --- | --- |
| AGENTS.md | 11,236 | 3,919 | 10,927 | 3,810 | 10,927 | 3,810 |
| role instructions | 3,110 | 1,085 | 3,110 | 1,084 | 3,110 | 1,084 |
| shell rules | 1,376 | 480 | 1,376 | 480 | 1,376 | 480 |
| session-start memory text | 2,724 | 1,005 | 2,747 | 1,014 | 2,782 | 1,028 |
| MCP: server instructions and tool names (no MCP schema loaded) | 4,658 | 1,719 | 4,758 | 1,757 | 4,758 | 1,758 |
| start message | 165 | 61 | 165 | 61 | 165 | 61 |
| remainder: Claude Code prompt, built-in tools, other reminders | 107,306 | 37,648 | 107,437 | 37,685 | 107,440 | 37,688 |

### Built-in tool schemas in the first call (R1; tokens estimated, inside the remainder)

| tool | characters | tokens |
| --- | --- | --- |
| Artifact | 38,185 | 13,318 |
| Workflow | 23,586 | 8,226 |
| Agent | 4,874 | 1,700 |
| ScheduleWakeup | 4,442 | 1,549 |
| AskUserQuestion | 4,275 | 1,491 |
| Bash | 4,046 | 1,411 |
| ReportFindings | 2,539 | 886 |
| Read | 2,063 | 720 |
| ListAgents | 1,992 | 695 |
| Skill | 1,832 | 639 |
| ToolSearch | 1,454 | 507 |
| all | 89,288 | 31,142 |

### The same reviews at 5-minute cache writes (counterfactual, Opus US$)

|  | as billed (1h) | 5m, same cache reads | 1h, first call cold | 5m, first call cold |
| --- | --- | --- | --- | --- |
| R1 | 0.3255 | 0.2304 | 0.6305 | 0.4181 |
| R2 | 1.1314 | 0.7886 | 1.4358 | 0.9759 |
| R3 | 1.0234 | 0.7237 | 1.3278 | 0.9111 |

### Second copy of the diff

|  | diff in brief (chars) | full fetches | fetched chars | same text | tokens (estimated) | US$ (estimated) | filtered or failed diff commands (chars) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 6,480 | 1 | 6,480 | yes | 2,696 | 0.0221 | none |
| R2 | 34,453 | 0 | none | n/a | none | none | Bash: diff --stat (failed) 74; Bash: filtered diff + cat 2910 |
| R3 | 34,715 | 0 | none | n/a | none | none | Bash: diff --stat (failed) 74; Bash: filtered diff 781 |

### Second copy of the plan in the brief

|  | plan section (chars) | same text as the plan report | tokens (estimated) | US$ (estimated) |
| --- | --- | --- | --- | --- |
| R1 | 6,244 | yes | 2,289 | 0.0192 |
| R2 | 11,257 | yes | 4,551 | 0.0400 |
| R3 | 11,257 | yes | 4,553 | 0.0401 |

<!-- account:end -->

## Sample

Five changes, the same for every setup, fixed on 2026-12-28 before any replay. No replay calls were made here: the spend is still **US$0 of US$12**.

```sh
node spikes/lean-reviewer/replay.ts select           # the eligible reviews, in order
node spikes/lean-reviewer/replay.ts prepare          # builds the fixtures and briefs, prints identity and brief hash
node spikes/lean-reviewer/replay.ts select --check   # both fail if the tables below differ
node spikes/lean-reviewer/replay.ts prepare --check
```

### Rule

- **Landed orders:** every `Work order <slug>, attempt <id>.` line in `git log b00a89c` (`main` when the sample was fixed).
- **First review:** the order's lowest-numbered reviewer attempt, started by 2026-12-29T03:30Z, whose brief holds some version of `.factory/stages/review.md` under `## Stage: review`, has no previous-review, fix-diff or owner's-directions section, and records a change identity. Its verdict is the last `OUTCOME:` line in its transcript. Orders with an `integration-N` attempt are left out.
- **Order:** `changes_requested` first, then the newest. The sample is the first five whose rebuild matches. All five matched, so nothing above them was passed over.
- **Fixture:** a shallow repository with the reviewed commit (`base` in `attempt.json`), the order's own commits under it, and their parent as `main`. It has no remote. `prepare` stops counting it as a match if it holds any other commit, so the later fixes are absent.
- **Brief:** the recorded `brief.md`, with only the stage text under `## Stage: review` replaced by today's where it differs. All setups get these bytes. S4 and S5 had `git diff main...HEAD` as the review command; the other stage lines are the same.

Fixtures and briefs are written to `$LEAN_SCRATCH` (default: `lean-reviewer` under the system temporary directory), mode 0700 and outside the repository. They are not committed. A later step reruns `prepare` if they are gone.

**Records read:** reviewer attempts' `brief.md`, `attempt.json` and the transcript it names, for the verdicts and findings; attempt directories were listed. No planner record, `attempt-result.json` or `churn.sqlite` was read.

### Tables

<!-- select:begin -->

184 orders landed at `b00a89c`; 22 have an eligible first review.

| excluded because | orders |
| --- | --- |
| no reviewer attempt | 88 |
| other stage text | 71 |
| integration lane | 3 |

| rank | order | review | verdict | started (UTC) |
| --- | --- | --- | --- | --- |
| 1 | `give-merges-bounded-priority-in-the-laye` | reviewer/1 | changes_requested | 2026-12-28T23:10:12.587Z |
| 2 | `limit-check-environments-and-disable-git` | reviewer/1 | changes_requested | 2026-12-28T22:40:49.941Z |
| 3 | `let-the-owner-take-eligible-curator-defa` | reviewer/1 | changes_requested | 2026-12-28T22:30:08.173Z |
| 4 | `add-a-read-only-production-report-for-th` | reviewer/1 | changes_requested | 2026-12-28T21:54:21.581Z |
| 5 | `finish-default-branch-merges-interrupted` | reviewer/1 | changes_requested | 2026-12-28T21:50:26.334Z |
| 6 | `give-workers-only-the-git-reads-their-ro` | reviewer/1 | changes_requested | 2026-12-28T21:48:46.396Z |
| 7 | `give-repeat-reviewers-the-earlier-findin` | reviewer/1 | changes_requested | 2026-12-28T21:33:27.638Z |
| 8 | `run-full-checks-periodically-and-draft-i` | reviewer/1 | changes_requested | 2026-12-28T19:53:54.086Z |
| 9 | `enable-adr-number-reservation-in-churn-s` | reviewer/1 | approve | 2026-12-29T03:20:08.738Z |
| 10 | `diagnose-and-retry-transient-local-chang` | reviewer/1 | approve | 2026-12-29T01:48:04.230Z |
| 11 | `reserve-adr-numbers-when-drafts-are-hand` | reviewer/1 | approve | 2026-12-29T01:43:55.476Z |
| 12 | `help-workers-catch-and-track-findings-be` | reviewer/1 | approve | 2026-12-28T23:30:32.277Z |
| 13 | `add-a-worked-web-ui-lane-example-to-the` | reviewer/1 | approve | 2026-12-28T23:13:30.329Z |
| 14 | `keep-worker-guidance-focused-on-what-wor-2` | reviewer/1 | approve | 2026-12-28T22:55:37.897Z |
| 15 | `let-the-owner-send-back-an-order-waiting` | reviewer/1 | approve | 2026-12-28T22:37:37.460Z |
| 16 | `let-the-owner-discard-requests-and-cance` | reviewer/1 | approve | 2026-12-28T22:36:07.029Z |
| 17 | `end-reported-attempts-when-hc-shows-no-s` | reviewer/1 | approve | 2026-12-28T22:35:40.155Z |
| 18 | `run-changed-integration-tests-before-lan` | reviewer/1 | approve | 2026-12-28T22:34:37.707Z |
| 19 | `show-the-foreman-who-handed-in-a-work-or` | reviewer/1 | approve | 2026-12-28T22:01:22.849Z |
| 20 | `reject-duplicate-adr-numbers-at-the-merg` | reviewer/1 | approve | 2026-12-28T21:44:50.388Z |
| 21 | `set-up-the-rules-testing-lane-and-its-ap` | reviewer/1 | approve | 2026-12-28T19:27:24.351Z |
| 22 | `shorten-churn-s-merge-gate-with-layered` | reviewer/1 | approve | 2026-12-28T17:16:56.202Z |

<!-- select:end -->

<!-- prepare:begin -->

|  | order | first verdict | start (`main`) | reviewed | order commits | change identity | diff equals brief's | replayed brief SHA-256 | brief bytes | stage text replaced |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | `give-merges-bounded-priority-in-the-laye` | changes_requested | `d650983c05` | `ea2dfc04d5` | 3 | match `6e612011b7c8` | yes | `2ca4614c1e3677ee5f8dfbcb00ce3ce1d7760ec9e5acc1363ebf62ec4a124f50` | 68,704 | no |
| S2 | `limit-check-environments-and-disable-git` | changes_requested | `0b5fbda541` | `5d81501d75` | 5 | match `2807b5f97f62` | yes | `b89bd447039b0fa3409cc2ebb284f6f45fa62902c5ea768d645cb2fbeede9f10` | 133,979 | no |
| S3 | `let-the-owner-take-eligible-curator-defa` | changes_requested | `4c85eb91d2` | `4e44b66ef1` | 2 | match `ce9daad59fd0` | yes | `344801e3ba52444d9089b8e6dc9a0288c36b8c0deaaf66a1d7e4a2177ea36370` | 116,161 | no |
| S4 | `add-a-read-only-production-report-for-th` | changes_requested | `326b7228ed` | `5780af9473` | 5 | match `9a74bcd6de2c` | yes | `a2d1ecc6e7dce165c8729e4e319be43d158ad238512087db316f5bc53bbdf31f` | 119,890 | yes |
| S5 | `finish-default-branch-merges-interrupted` | changes_requested | `326b7228ed` | `f77e4b7756` | 3 | match `405dd72f9c9e` | yes | `467ca3a250b8f854f874e8021f52568b7e493c69275615ab1ccd6e5fd0abae95` | 67,388 | yes |

No eligible review ranked above the last one was passed over.

<!-- prepare:end -->

### Required findings to score (pre-registered)

Paraphrased from each first review's final message. A replay repeats a finding if it names the same defect, whatever its wording. **No replayer may read this file, the worktree it is in, the main checkout, the Churn state directory or `~/.claude/projects`**; the setups must enforce that.

| id | required finding |
| --- | --- |
| S1.1 | No test shows that a restarted merge keeps its priority: the test with that name would pass even if the restart lost it. |
| S2.1 | The new ADR takes number 0090, which `main` already uses, so the ADR index test fails the merge. |
| S3.1 | Taken defaults are keyed by question text alone, so two decisions with the same wording lose one, and the owner never sees it. |
| S3.2 | No test covers that `public_name` and `breaking` become must-ask once a lane definition is proposed. |
| S3.3 | No test covers that answers written by a grant are left out of `replies`, which `revised_defaults` relies on. |
| S4.1 | The report integration test reuses the order slug `second`; the duplicate attempt insert throws, so no test in the file runs. |
| S4.2 | No test covers that an undated landing or unknown Hand in makes the time shares (and, for a landing, first-pass yield) null. |
| S4.3 | No test tells p90 from the maximum: no cohort has ten landings. |
| S5.1 | The landing record is deleted whenever `fastForward` does not report `merged`, even if the target did move, so recovery loses its only evidence. |
| S5.2 | The rules catalogue entry D-10 still says that the integration results with the fix are pending: nothing shows the recovery cases passing. |

### Limits of this sample

- **Few findings:** 10 in all, 1 each in S1 and S2. Six are about missing or broken tests or a stale document, not wrong behavior.
- **Picked for findings:** all five first reviews asked for changes, so the sample says nothing about false alarms on changes that were approved, beyond new findings in the replays.
- **Larger than usual, probably:** the briefs are 67–134 kB. The five were not compared with the other 17 eligible reviews, and their historical cost was not measured. Step 4 should expect to cut to three (S1–S3) if the reservations do not fit.
- **Two review shapes:** S2 and S3 were offered `too_large` (the one review of a one-order feature); S1, S4 and S5 are standalone reviews.
- **Findings not re-proved:** they were not checked against the code here. For S2.1, the fixture was checked: its `main` holds the other 0090 ADR, and the reviewed commit holds both.
- **Not identical inputs:** the briefs name files in the state directory (`Full result: …`) that a replayer cannot read. A shallow fixture also has no older history, which the original reviewer's worktree had.
- **Verdict source:** 88 landed orders have no reviewer attempt directory, and 71 first reviews have other stage text. The records do not say whether any of those were build reviews under a text that was never committed.

## Setups

Built in task 3, which made no model call. Task 4 then ran A and B and blocked C ("Runs").

```sh
node spikes/lean-reviewer/replay.ts selfcheck    # no model call; needs `pi` and `ai-memory`, not the owner's records
node spikes/lean-reviewer/replay.ts run S1 A     # one paid replay (S1-S3, A or B)
node spikes/lean-reviewer/replay.ts ledger       # checks every row and totals the spend
```

Output of `selfcheck` as the code now stands (Node 26.14):

```
ok - the report's own ledger is readable
ok - a launch over the cap is refused
ok - setup C is refused before anything is reserved
ok - spend, open reservations and the next exposure stay within US$12
ok - an unpriced or other model, or a run over its reservation, stops further runs
ok - an unknown price, or no bound, is refused
ok - unknown usage keeps its reservation; known usage is settled
ok - a damaged ledger is refused
ok - each setup has at most five replays
ok - the diff arguments match exactly
ok - the file tools refuse paths outside the clone and brief
ok - a worst case is above what the same bytes could cost
ok - Pi offers exactly the four tools, runs them, and refuses a path outside
ok - an aborted Pi request never reaches the provider
ok - Pi stops before the request that could pass the run's reservation
ok - a gateway, custom endpoint or injected key is refused, and Claude variables are dropped
ok - session-start text loses the lines about sampled orders
ok - A and B render with their differences, their denies and no hook of the owner's
ok - the audit flags a read outside the clone and brief
ok - only S1 to S3 are replayed
ok - the throwaway memory store serves the twelve tools a reviewer saw
21 checks passed; no model was called.
```

| | A: today's | B: lean Claude Code | C: Pi |
| --- | --- | --- | --- |
| launch | `createClaudeCodeAdapter().prepare()` of today's `reviewer` role | the same adapter, role stripped | `isolation()`, `agentDir()`, `spawnPi()` of `pi.ts` |
| model | `opus` | `opus` | `openai-codex/gpt-6.2-sol`, thinking `medium` |
| system prompt | default plus `instructions.md` | `instructions.md` alone: reviewer instructions, shell rules, the refused-shell-write warning | reviewer instructions |
| tools | as today | `Read`, `Grep`, `Glob`, `Bash` | `read`, `ls`, `grep`, `review_diff` |
| MCP, hooks | `ai-memory` on a throwaway store; two stand-in hooks | none | none |
| may run | as today | only the exact diff command by rule | no shell |
| budget / exposure, US$ | 2.50 / 4.99 | 2.00 / 4.49 | blocked ("Runs") |

**Deviations of A from today's launch:**

- Adds `-p`, `--output-format stream-json --verbose` (the brief asked for JSON output; the stream also shows each tool call, for the audit), `--max-budget-usd 2.5` (2 for B) and `--no-session-persistence`.
- Sets the limits `CLAUDE_CONTROLS` in `replay.ts`: 200,000 compact window, no 1M context, 32,000 output tokens, no retries or non-streaming fallback, no title, suggestion or other nonessential traffic.
- `ai-memory` runs on a new, empty store over local HTTP, through the same `mcp-bridge --profile core`. Searches return nothing.
- The role's memory hooks are replaced. `SessionStart` prints the text recorded in the original review's transcript, without lines that name a sampled order or quote a `Read the brief` session. `PreToolUse` refuses `Agent`, `Task` and `Workflow`; their schemas stay in the context.
- Adds `Read` deny rules for every worktree of this repository, `~/.local/state/churn`, `~/.claude`, `~/.pi`, the `ai-memory` data directory and earlier runs' output.
- Leaves out the account's own MCP servers: the user config was not read. Step 1 saw `context7` arrive in all three historical reviews and never be called, so A's context is about 3,200 tokens (estimated there) smaller after the first call.

**Shell reads are not sandboxed.** The deny rules may not cover every command Claude Code runs without a rule. The audit (`outside` in `replay.ts`) marks a run contaminated for any successful call that reads, or might read, outside the clone and brief. A contaminated run does not count for finding coverage.

**Accounts, checked 2026-12-28 with no model call.** `claude auth status`, run with no `CLAUDE_CONFIG_DIR`, gave `claude.ai firstParty max` (only those fields were printed). A and B load no user settings (`--setting-sources ""`). Pi's personal sign-in is the one in `~/.pi/agent`, listed with the binary the replay runs:

```sh
# <dir> is a new mode-0700 folder holding only a link, auth.json, to ~/.pi/agent/auth.json
PI_CODING_AGENT_DIR=<dir> command ~/.pi/agent/bin/pi --offline --list-models
```

It listed `openai` and `openai-codex` models, `openai-codex/gpt-6.2-sol` among them, and no `anthropic` one. In the owner's interactive shells `pi` is a function that defaults to the work profile (`~/.pi/agent-work`); run Pi by its path. This attempt's first two listings went through that function: both reported no models, and called none.

**Pi's choices:** with no Claude model in that account, **C changes the harness and the model together**. `gpt-6.2-sol` is the model the repository's Pi roles already use; `medium` thinking is a choice of this spike. Its settings are `transport: sse`, no agent or provider retries, no compaction, no cache warming.

### How Pi is stopped

**Superseded for setup C** by "Setup C on the personal subscription": the predicted-cost guard is gone. The text below records what task 3 built.

The extension prices each request before it is sent: the payload's bytes plus 20,000 as input tokens, all at the dearest input rate, plus 128,000 output tokens. It calls `ctx.abort()` if that and the run's spend so far pass the run's US$6 reservation. An approved request that reports no usage is counted at that worst case, and leaves the whole reservation open.

Shown against a local stub, with a made-up sign-in: an aborted request does not reach the provider, and the second request is not sent once the first one's usage leaves too little. Pi only logs an exception in `before_provider_request` and sends the request, so every refusal is `ctx.abort()`. This model declares its tools in `additional_tools` items inside `input`, not in `tools`; the guard reads both and requires exactly the four.

What the bound rests on:

- No token is shorter than one byte.
- 20,000 tokens covers what the provider adds out of sight. **This is an assumption.**
- The provider keeps to the model's [128,000 output limit](https://developers.openai.com/api/docs/models/gpt-6.2-sol), which includes reasoning. Pi sends no `max_output_tokens`.
- A request costs at most the list price. The account is a subscription, so the figures are notional.

Bytes overstate tokens about threefold, so the guard may stop a long review early. Above about 250,000 bytes the long-context rates apply to the worst case.

### The stop rule

**Superseded for setup C**, which has no cost stop. It still describes how the A and B rows of the ledger were reserved.

**Changed in task 4** (see "Runs"): total exposure may not pass US$12, the US$15 allowance below is gone, and C is blocked.

Before each launch, `reserve` in `replay.ts` writes a ledger row holding the run's **exposure**, the most it can cost. It refuses the run if any of these holds:

- spend so far (settled costs, and the full exposure of every open run) plus the run's **budget** passes US$12
- spend so far plus the run's **exposure** passes US$15
- the model has no price, or the setup has had five replays
- an earlier Claude run resolved to a model other than `claude-opus-5-6`, an earlier run named an unpriced model, or a settled run cost more than its exposure

| setup | budget | exposure | made of |
| --- | --- | --- | --- |
| A | 2.50 | 4.99 | budget + one response of 200,000 input at the 1-hour write rate and 32,000 output (US$2.24) + US$0.25 for helpers |
| B | 2.00 | 4.49 | the same |
| C (as built in task 3; now blocked) | min(6, what is left of 12); refused under 2.50 | the same | the guard below sends no request whose worst case would pass it |

A run whose result is missing, names an unpriced model, or reports more cost than its token counts explain stays open at its full exposure. All Claude cache writes are settled at the 1-hour rate.

**What the Claude exposure rests on**, none of it observed:

- The documented overshoot is one response: "Spend can therefore pass the cap by up to the cost of that one response, plus anything that subagents still running at that moment spend" ([agent loop](https://code.claude.com/docs/en/agent-sdk/agent-loop)). Subagents are refused by A's hook and absent from B's tools.
- No request exceeds 200,000 input or 32,000 output tokens. `CLAUDE_CODE_DISABLE_1M_CONTEXT` and `CLAUDE_CODE_MAX_OUTPUT_TOKENS` are client settings.
- Helper requests cost at most US$0.25. The nonessential ones are turned off.
- With retries and the non-streaming fallback off, nothing sends a request again outside the budget. The docs read do not describe output-limit recovery.

The owner accepted the overshoot and helper charges. A budget is checked against US$12 before a run, so planned spend stays under it; a later run is refused if the ledger shows a bound broken.

**Not verified in task 3:**

- No A or B launch: whether `claude` accepts the rendered flags, which model `opus` resolves to, and what its JSON output holds are first seen in task 5.
- No Pi request to the real provider: the guard and the usage it records were run against the local stub only.
- Spiker session cost, which is separate from the replay cap: unavailable.

**Expected spend is not reserved.** The historical reviews cost US$0.33–1.13, with a warm cache and smaller briefs than S2 and S3. Nine runs may not all fit in US$12; a run that reaches its budget is partial and counts. An open Claude run takes US$4.49–4.99 of the US$12, so two of them would end the replays.

## Price card

US$ per million tokens, standard tier, read 2026-12-28. The same values are in `PRICES` in `pi-reviewer.ts`.

| model | input | 5-minute write | 1-hour write | cache read | output |
| --- | --- | --- | --- | --- | --- |
| `claude-opus-5-6` | 4 | 5 | 8 | 0.20 | 20 |
| `claude-sonnet-5-6` | 2 | 2.50 | 4 | 0.10 | 10 |
| `claude-haiku-5-5`, to 100,000 input | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 |
| `claude-haiku-5-5`, above | 0.50 | 0.625 | 1 | 0.05 | 2.50 |
| `claude-haiku-4-5-20251001` | 1 | 1.25 | 2 | 0.10 | 5 |
| `gpt-6.2-sol`, to 272,000 input | 2 | 2.50 | 5 | 0.10 | 10 |
| `gpt-6.2-sol`, above | 4 | 5 | 10 | 0.20 | 15 |

Sources: [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing), [OpenAI](https://developers.openai.com/api/docs/pricing). The fitted Opus rates of step 1 agree. OpenAI labels its two write rates "30m" and "12h"; Pi reports one write count, so the dearer one is used. A Claude result does not split cache writes, so all are settled at the 1-hour rate. A model not listed here keeps its run open.

## Spend ledger

`replay.ts` writes a row before each launch and settles it from reported usage. An open row counts its whole reservation. A row it would not have written itself is refused.

<!-- ledger:begin -->

| run | setup | change | model | status | reserved US$ | settled US$ | usage (input/read/write5m/write1h/output) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1-A-1 | A | S1 | claude-opus-5-6 | settled | 4.990000 | 1.184622 | claude-opus-5-6 12/369051/0/122978/6347 |
| S1-B-1 | B | S1 | claude-opus-5-6 | settled | 4.490000 | 0.914005 | claude-opus-5-6 12/231987/0/93110/6134 |
| S2-B-2 | B | S2 | claude-opus-5-6 | settled | 4.490000 | 1.116952 | claude-opus-5-6 14/399581/0/110845/7511 |
| S2-A-2 | A | S2 | claude-opus-5-6 | settled | 4.990000 | 1.301183 | claude-opus-5-6 20/950454/0/118564/8125 |
| S3-A-3 | A | S3 | claude-opus-5-6 | settled | 4.990000 | 1.254743 | claude-opus-5-6 14/570053/0/119382/9281 |
| S3-B-3 | B | S3 | claude-opus-5-6 | settled | 4.490000 | 0.832120 | claude-opus-5-6 8/107958/0/86427/5954 |

<!-- ledger:end -->

`node spikes/lean-reviewer/replay.ts ledger`, after the last run:

```
6 runs; US$6.603625 settled, US$0.000000 still reserved, US$5.396375 of US$12 left.
```

- **Cap:** US$6.603625 of US$12, with no open reservation. These six are the only replay model calls under this cap; tasks 1–3 made none.
- **Exact at list rates:** every cache write in the six outputs was a 1-hour one (5-minute writes: measured zero), so pricing all writes at the 1-hour rate overstates nothing. Each row equals the CLI's own `total_cost_usd`. No helper model appears in any run's usage.
- **Notional money:** the account is a subscription (`claude.ai`, `firstParty`, `max`), checked by the harness before each launch.
- **Spiker session cost:** unavailable. It is not part of the cap.

## Runs

Task 4, 2026-12-28. Claude Code 2.1.358, model `claude-opus-5-6` in every run (from the run output, asked for as `opus`). Launch order: S1 A then B, S2 B then A, S3 A then B. The number in a run ID counts that setup's runs.

```sh
node spikes/lean-reviewer/replay.ts prepare --check   # same fixtures and briefs as in Sample: it matched before the first run
node spikes/lean-reviewer/replay.ts run S1 A          # one paid run each, as in the table
node spikes/lean-reviewer/replay.ts ledger            # reproduces the costs from the recorded usage
```

Rates for all six, US$ per million: input 4, cache read 0.20, 1-hour write 8, output 20.

| run | change | setup | fresh input | cache read | write 5m | write 1h | output | model calls | tool calls | refused | minutes | cost US$ | verdict | valid |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1-A-1 | S1 | A | 12 | 369,051 | 0 | 122,978 | 6,347 | 6 | 22 | 0 | 1.01 | 1.184622 | approve | yes |
| S1-B-1 | S1 | B | 12 | 231,987 | 0 | 93,110 | 6,134 | 6 | 19 | 0 | 0.95 | 0.914005 | approve | yes |
| S2-B-2 | S2 | B | 14 | 399,581 | 0 | 110,845 | 7,511 | 7 | 15 | 1 | 1.21 | 1.116952 | changes_requested | yes |
| S2-A-2 | S2 | A | 20 | 950,454 | 0 | 118,564 | 8,125 | 10 | 36 | 5 | 1.24 | 1.301183 | changes_requested | yes, after repair 4 |
| S3-A-3 | S3 | A | 14 | 570,053 | 0 | 119,382 | 9,281 | 7 | 21 | 0 | 1.42 | 1.254743 | changes_requested | yes |
| S3-B-3 | S3 | B | 8 | 107,958 | 0 | 86,427 | 5,954 | 4 | 7 | 0 | 0.93 | 0.832120 | changes_requested | yes |

"Refused" counts the run's permission denials; all six were `Bash` searches. Every run ended with result `success`; none was partial or retried. The token, call and refusal figures come from each run's `output.jsonl` and `result.json`; minutes are the harness's wall clock.

### Blocked: setup C (S1–S3, three runs)

**Superseded:** the cost bound no longer blocks C. For what C now requires, see "Setup C on the personal subscription".

No Pi request was sent to the real provider, so C's tokens, calls, minutes and cost are **unavailable**.

- Pi's guard bounds a request's input as the payload's bytes plus 20,000 tokens. The 20,000 is an assumption, not a documented bound.
- Without it, the bound is the model's largest request, `PI_MAX_INPUT` = 922,000 input and 128,000 output tokens: **US$11.14** (`worstCase` on a 2 MB payload). The harness's constant for the input was not re-checked against the price or model pages here.
- One C run could have fitted only as the very first launch, reserving the whole cap, and one request without reported usage would then have ended A and B too. It could not give three matched changes. With US$5.40 left, none fits now.
- `replay.ts run <change> C` now refuses before anything is reserved.

So **there are no three-way matches**: three matched A/B pairs, and nothing about Pi. S4 and S5 were not run (nine planned runs were S1–S3 only).

### A against B, per change (measured)

| change | A US$ | B US$ | B saves US$ | B saves | A calls / B calls | A minutes / B minutes |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | 1.1846 | 0.9140 | 0.2706 | 23% | 6 / 6 | 1.01 / 0.95 |
| S2 | 1.3012 | 1.1170 | 0.1842 | 14% | 10 / 7 | 1.24 / 1.21 |
| S3 | 1.2547 | 0.8321 | 0.4226 | 34% | 7 / 4 | 1.42 / 0.93 |
| all | 3.7405 | 2.8631 | 0.8775 | 23% | 23 / 17 | 3.67 / 3.09 |

One run per setup per change: the spread between two runs of the same setup was not measured, so no difference here is shown to be more than chance. Cache effects are not separated out. The first call of A read 0, 24,881 and 24,881 cached tokens in S1–S3, and that of B 0, 5,750 and 5,750; this favors A in S2 and S3 as billed.

### How far A is from today's launch

A's first call is 28,912, 28,976 and 28,877 tokens (measured), against about 45,900 in the three historical reviews of "Where the tokens go". In print mode A was offered 36 tools and no `Artifact` or `AskUserQuestion` (about 13,300 and 1,500 tokens there, estimated), and it has no account MCP server. B's first call is 6,715, 6,707 and 6,715 tokens. So **the savings above are replay A against replay B, not today's reviews against B**, and are probably smaller than the latter.

### Required findings each run reported

Paraphrased from the runs' final messages, so that scoring does not depend on scratch files. Scored in "Scoring" below.

- **S1-A-1:** none. Notes: no test for the foreman's merge priority, the fallback when the factory does not load, or the migration's `UPDATE`; `ps` runs under the database write lock; an import line; the new ordering tests are integration tests that an ordinary merge leaves out.
- **S1-B-1:** none. Notes: the same three missing tests; after the switch is turned off, a `fifo` merge can be a third one ahead of a diagnostic; integration tests left out of an ordinary merge.
- **S2-B-2:** `[wrong-behavior]` ADR number 0090 is already taken, so the ADR index test fails. Notes: a `wt.test.ts` hook case may skip on an older Git; the no-hooks test in `proofs.test.ts` has no control.
- **S2-A-2:** `[wrong-behavior]` the same ADR number. `[other]` existing tests in `merge-3.test.ts:522`, `merge-2.test.ts:132` and `feature-landing.test.ts:132` expect the old end of a failed check's log and will fail. Notes: files missing from the plan's list; the same missing control; two unconfirmed assumptions about `wt` and Git; run `churn full-check` first.
- **S3-A-3:** `[missing-test]` four: the `definesLane` must-ask rule (`curator.ts:240`, `:268`); `withRevisions` and `revisable` (`curator-defaults.ts:38`, `curator.ts:211`); grant answers left out of `replies` (`curate.ts:256`); `keepDefaults` recovery after a killed run (`curate.ts:224`). Notes: no test of `defaultsText`; a reworded question keeps the old assumption; `AGENTS.md` is protected; integration tests still to run.
- **S3-B-3:** `[missing-test]` two: `definesLane`; the recovery at `curate.ts:224`. Notes: questions with the same text collapse into one entry and one guess is lost; a reworded question is not removed; no test leaves grant answers out of `replies`; integration tests still to run; `AGENTS.md` is protected.

### Changes to the harness in task 4

1. **Cap (rule).** Exposure may now never pass US$12; before, it could reach US$15. "The stop rule" and the Owner instructions' US$15 allowance are superseded by this task's brief.
2. **Setup C (rule).** Blocked, as above. The unused launch code and `PI_BUDGET`/`PI_MINIMUM` were removed; the guard and its stub checks remain. "Setups" still describes how C would launch.
3. **Model calls.** The result of a Claude run now records them.
4. **Audit fault.** S2-A-2's `result.json` says `contaminated: true`. The only flagged word was `~~~~`, a Markdown fence in `grep -rnE "excerpt\(|~~~~" packages/cli/src packages/cli/test`, which reads nothing outside the clone. The audit now counts a tilde only as `~`, `~/…` or `~user`. The other flags in its rule, applied again to all successful `Bash` calls of the six runs, found nothing.

Repairs 1–3 were made before the first launch; repair 4 after the fourth, and it changes no launch or cost.

### Checks

`node spikes/lean-reviewer/replay.ts selfcheck` after repair 4:

```
21 checks passed; no model was called.
```

The `tsc` command of the plan on `spikes/lean-reviewer/*.ts` passed with no output.

### Not verified

- Anything about Pi against the real provider (at task 4; see "C: first round").
- The Claude exposure was not tested: no run reached its budget. It rests on the client's 200,000 compact window, its 32,000 output limit and a US$0.25 allowance for helpers.
- Whether the deny rules cover every shell read. The audit is by command text.
- What `claude -p` itself wrote under the owner's Claude configuration, such as its own bookkeeping in `~/.claude.json`.
- Raw outputs are uncommitted, in `$TMPDIR/lean-reviewer/runs/`, which a reboot or cleanup can clear. The clones had no changes after the runs.


## Scoring

Task 5 scored A and B, and task 4 of the Pi plan added C. **Neither made a paid or live call; the replay spend stays US$6.603625 of US$12.** The spiker's own session cost is unavailable.

```sh
node spikes/lean-reviewer/replay.ts summary           # prints the tables below from the ledger, the run table and the scores
node spikes/lean-reviewer/replay.ts summary --check   # fails if they differ
```

`summary` needs no scratch file. The first-call figures and the scores are typed into `replay.ts`: the scores are this spiker's judgement, not a computation.

**Method.** Each run's final message was compared with the pre-registered findings by defect, not wording. A finding counts as new only if the recorded review's final message (in its transcript) neither required nor noted it. Claims about the merge are judged by the rules and code of the fixture, not by later ADRs. "Required" means a `required` line; "note" means the same defect raised without requiring a fix, which does not send the change back. New findings were judged by reading the reviewed commit in the fixture, and where possible the change that landed (`f2df107`, `82ca654`, `69df238`). No test was run on the fixtures.

**What the scores say about A and B** (C follows under "Scoring setup C")

- **S1.1 is a shared miss.** The fixture's restart test gives the same places for a FIFO ticket, as the comment that landed with the fix says. A stated that the new tests cover each acceptance item, which is wrong.
- **The strongest difference is S2.** A required the three stale expectations. The landed change updates `merge-3.test.ts` exactly as A asked, and `main` at `b00a89c` expects the same line in the other two. B made 15 tool calls to A's 36.
- **S3 differs in strength more than in what was seen.** B saw the collapsed questions (S3.1), which A missed, but only noted them. It also only noted the untested grant filter (S3.3), which A required.
- **Severity is not discovery.** Both made the untested `keepDefaults` recovery required; the recorded S3 review had it as a note.
- **No new required finding of A or B was invalid.** One note was, A's in S2: it said the merge would run the changed integration files. At that commit an ordinary merge leaves out every `full` check. The S1 note that the merge leaves out the new ordering tests is valid for the same reason.
- **Corrected after review.** An earlier version judged both merge notes by ADR 0094, which the fixtures predate, and counted the `keepDefaults` finding as new.

**What this cannot show**

- There are only five recorded findings on three changes, and four are about tests or numbering, not behavior. One run per setup per change: a second run of the same setup might differ as much as A and B do.
- All three changes were picked because a review asked for changes. Nothing here measures false alarms on good changes.
- A and B share the model (`claude-opus-5-6`), so no model difference is between them. The recorded reviews were interactive launches with other tools and context.
- No run is marked contaminated after repair 4, but the audit reads command text only.
- B removed several things at once, so no difference can be put down to any one of them.

**What is measured, modeled or unavailable**

- **Measured:** tokens, calls, refusals and minutes of the six runs.
- **List price:** US$ is measured tokens at the price card's rates. It equals the CLI's `total_cost_usd`. The account is a subscription, so **no money was observed to be charged**, and what counts against plan limits is unavailable.
- **Modeled:** the three "modeled" rows below. "First call cold" writes the first call's cached tokens instead of reading them, which removes the warmth A had from earlier sessions (24,881 tokens in S2 and S3) and B had (5,750). "No caching" prices every input token at US$4 per million; no launch would bill this. Its 52% shows how much B's smaller, shorter runs would matter without a cache.
- **Cache writes are most of the bill:** US$2.89 of A's 3.74 and 2.32 of B's 2.86 (360,924 and 290,382 tokens at US$8 per million).
- **Unavailable:** today's interactive launch and the spiker's session. Setup C's figures are in the first three tables below, and its scores in the columns C1 and C2.

<!-- summary:begin -->

#### Runs (A and B are the historical rows; C is `openai-codex/gpt-6.2-sol`)

| run | status | minutes | model calls | tool calls | refused calls | fresh input | cache read | cache write | output | list-price equivalent US$ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1-A-1 | completed | 1.01 | 6 | 22 | 0 | 12 | 369,051 | 122,978 | 6,347 | 1.1846 |
| S1-B-1 | completed | 0.95 | 6 | 19 | 0 | 12 | 231,987 | 93,110 | 6,134 | 0.9140 |
| S2-B-2 | completed | 1.21 | 7 | 15 | 1 | 14 | 399,581 | 110,845 | 7,511 | 1.1170 |
| S2-A-2 | completed | 1.24 | 10 | 36 | 5 | 20 | 950,454 | 118,564 | 8,125 | 1.3012 |
| S3-A-3 | completed | 1.42 | 7 | 21 | 0 | 14 | 570,053 | 119,382 | 9,281 | 1.2547 |
| S3-B-3 | completed | 0.93 | 4 | 7 | 0 | 8 | 107,958 | 86,427 | 5,954 | 0.8321 |
| S1-C-1 | completed | 1.69 | 14 | 33 | 0 | 60,890 | 521,260 | 0 | 3,184 | 0.2057 |
| S2-C-1 | completed | 2.79 | 19 | 54 | 1 | 114,219 | 1,376,877 | 0 | 5,618 | 0.4223 |
| S3-C-1 | completed | 1.85 | 14 | 46 | 0 | 99,240 | 738,763 | 0 | 3,659 | 0.3089 |
| S1-C-2 | completed | 2.65 | 19 | 36 | 0 | 64,716 | 807,383 | 0 | 3,545 | 0.2456 |
| S2-C-2 | completed | 2.34 | 16 | 56 | 1 | 109,410 | 1,091,560 | 0 | 4,776 | 0.3757 |
| S3-C-2 | completed | 2.04 | 16 | 51 | 0 | 93,742 | 964,178 | 0 | 3,822 | 0.3221 |

#### Requests of C (each priced by itself)

| run | request | fresh input | cache read | cache write | output | rate tier | list-price equivalent US$ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1-C-1 | 1 | 1,103 | 0 | 0 | 66 | standard | 0.002866 |
| S1-C-1 | 2 | 15,108 | 1,100 | 0 | 70 | standard | 0.031026 |
| S1-C-1 | 3 | 4,957 | 16,205 | 0 | 14 | standard | 0.011675 |
| S1-C-1 | 4 | 9,249 | 21,159 | 0 | 111 | standard | 0.021724 |
| S1-C-1 | 5 | 5,223 | 30,405 | 0 | 129 | standard | 0.014776 |
| S1-C-1 | 6 | 5,116 | 35,625 | 0 | 262 | standard | 0.016414 |
| S1-C-1 | 7 | 3,574 | 40,738 | 0 | 139 | standard | 0.012612 |
| S1-C-1 | 8 | 3,988 | 44,309 | 0 | 490 | standard | 0.017307 |
| S1-C-1 | 9 | 3,105 | 48,294 | 0 | 150 | standard | 0.012539 |
| S1-C-1 | 10 | 3,403 | 51,396 | 0 | 352 | standard | 0.015466 |
| S1-C-1 | 11 | 3,495 | 54,796 | 0 | 102 | standard | 0.013490 |
| S1-C-1 | 12 | 944 | 58,288 | 0 | 116 | standard | 0.008877 |
| S1-C-1 | 13 | 490 | 59,229 | 0 | 474 | standard | 0.011643 |
| S1-C-1 | 14 | 1,135 | 59,716 | 0 | 709 | standard | 0.015332 |
| S2-C-1 | 1 | 1,100 | 0 | 0 | 63 | standard | 0.002830 |
| S2-C-1 | 2 | 15,675 | 1,097 | 0 | 71 | standard | 0.032170 |
| S2-C-1 | 3 | 13,934 | 16,769 | 0 | 72 | standard | 0.030265 |
| S2-C-1 | 4 | 11,102 | 30,700 | 0 | 14 | standard | 0.025414 |
| S2-C-1 | 5 | 23,236 | 41,799 | 0 | 138 | standard | 0.052032 |
| S2-C-1 | 6 | 4,490 | 65,032 | 0 | 141 | standard | 0.016893 |
| S2-C-1 | 7 | 4,460 | 69,519 | 0 | 161 | standard | 0.017482 |
| S2-C-1 | 8 | 5,056 | 73,976 | 0 | 305 | standard | 0.020560 |
| S2-C-1 | 9 | 5,676 | 79,029 | 0 | 175 | standard | 0.021005 |
| S2-C-1 | 10 | 3,398 | 84,702 | 0 | 389 | standard | 0.019156 |
| S2-C-1 | 11 | 4,294 | 88,097 | 0 | 319 | standard | 0.020588 |
| S2-C-1 | 12 | 4,146 | 92,388 | 0 | 437 | standard | 0.021901 |
| S2-C-1 | 13 | 1,912 | 96,531 | 0 | 679 | standard | 0.020267 |
| S2-C-1 | 14 | 3,437 | 98,440 | 0 | 249 | standard | 0.019208 |
| S2-C-1 | 15 | 2,626 | 101,874 | 0 | 431 | standard | 0.019749 |
| S2-C-1 | 16 | 4,399 | 104,497 | 0 | 78 | standard | 0.020028 |
| S2-C-1 | 17 | 1,259 | 108,893 | 0 | 575 | standard | 0.019157 |
| S2-C-1 | 18 | 3,239 | 110,149 | 0 | 541 | standard | 0.022903 |
| S2-C-1 | 19 | 780 | 113,385 | 0 | 780 | standard | 0.020699 |
| S3-C-1 | 1 | 1,103 | 0 | 0 | 66 | standard | 0.002866 |
| S3-C-1 | 2 | 15,353 | 1,100 | 0 | 74 | standard | 0.031556 |
| S3-C-1 | 3 | 6,239 | 16,450 | 0 | 75 | standard | 0.014873 |
| S3-C-1 | 4 | 7,096 | 22,686 | 0 | 75 | standard | 0.017211 |
| S3-C-1 | 5 | 6,062 | 29,779 | 0 | 14 | standard | 0.015242 |
| S3-C-1 | 6 | 18,732 | 35,838 | 0 | 161 | standard | 0.042658 |
| S3-C-1 | 7 | 10,537 | 54,567 | 0 | 213 | standard | 0.028661 |
| S3-C-1 | 8 | 9,700 | 65,101 | 0 | 255 | standard | 0.028460 |
| S3-C-1 | 9 | 6,968 | 74,798 | 0 | 219 | standard | 0.023606 |
| S3-C-1 | 10 | 899 | 81,763 | 0 | 516 | standard | 0.015134 |
| S3-C-1 | 11 | 4,565 | 82,659 | 0 | 407 | standard | 0.021466 |
| S3-C-1 | 12 | 2,936 | 87,221 | 0 | 321 | standard | 0.017804 |
| S3-C-1 | 13 | 6,496 | 90,154 | 0 | 543 | standard | 0.027437 |
| S3-C-1 | 14 | 2,554 | 96,647 | 0 | 720 | standard | 0.021973 |
| S1-C-2 | 1 | 1,103 | 0 | 0 | 66 | standard | 0.002866 |
| S1-C-2 | 2 | 15,108 | 1,100 | 0 | 70 | standard | 0.031026 |
| S1-C-2 | 3 | 4,957 | 16,205 | 0 | 14 | standard | 0.011675 |
| S1-C-2 | 4 | 9,249 | 21,159 | 0 | 34 | standard | 0.020954 |
| S1-C-2 | 5 | 2,652 | 30,405 | 0 | 125 | standard | 0.009595 |
| S1-C-2 | 6 | 7,283 | 33,054 | 0 | 181 | standard | 0.019681 |
| S1-C-2 | 7 | 2,142 | 40,334 | 0 | 163 | standard | 0.009947 |
| S1-C-2 | 8 | 6,024 | 42,473 | 0 | 127 | standard | 0.017565 |
| S1-C-2 | 9 | 338 | 48,494 | 0 | 199 | standard | 0.007515 |
| S1-C-2 | 10 | 1,482 | 48,829 | 0 | 280 | standard | 0.010647 |
| S1-C-2 | 11 | 1,440 | 50,308 | 0 | 209 | standard | 0.010001 |
| S1-C-2 | 12 | 3,064 | 51,745 | 0 | 168 | standard | 0.012982 |
| S1-C-2 | 13 | 4,066 | 54,806 | 0 | 335 | standard | 0.016963 |
| S1-C-2 | 14 | 1,076 | 58,869 | 0 | 205 | standard | 0.010089 |
| S1-C-2 | 15 | 366 | 59,942 | 0 | 201 | standard | 0.008736 |
| S1-C-2 | 16 | 1,154 | 60,305 | 0 | 51 | standard | 0.008849 |
| S1-C-2 | 17 | 2,166 | 61,456 | 0 | 228 | standard | 0.012758 |
| S1-C-2 | 18 | 664 | 63,619 | 0 | 75 | standard | 0.008440 |
| S1-C-2 | 19 | 382 | 64,280 | 0 | 814 | standard | 0.015332 |
| S2-C-2 | 1 | 1,100 | 0 | 0 | 63 | standard | 0.002830 |
| S2-C-2 | 2 | 15,675 | 1,097 | 0 | 71 | standard | 0.032170 |
| S2-C-2 | 3 | 10,713 | 16,769 | 0 | 72 | standard | 0.023823 |
| S2-C-2 | 4 | 14,323 | 27,479 | 0 | 14 | standard | 0.031534 |
| S2-C-2 | 5 | 23,236 | 41,799 | 0 | 165 | standard | 0.052302 |
| S2-C-2 | 6 | 7,665 | 65,032 | 0 | 276 | standard | 0.024593 |
| S2-C-2 | 7 | 6,794 | 72,694 | 0 | 228 | standard | 0.023137 |
| S2-C-2 | 8 | 5,880 | 79,485 | 0 | 230 | standard | 0.022009 |
| S2-C-2 | 9 | 3,906 | 85,362 | 0 | 342 | standard | 0.019768 |
| S2-C-2 | 10 | 5,829 | 89,265 | 0 | 291 | standard | 0.023495 |
| S2-C-2 | 11 | 2,262 | 95,091 | 0 | 385 | standard | 0.017883 |
| S2-C-2 | 12 | 4,188 | 97,350 | 0 | 212 | standard | 0.020231 |
| S2-C-2 | 13 | 2,622 | 101,535 | 0 | 479 | standard | 0.020188 |
| S2-C-2 | 14 | 2,584 | 104,154 | 0 | 83 | standard | 0.016413 |
| S2-C-2 | 15 | 981 | 106,735 | 0 | 1,176 | standard | 0.024396 |
| S2-C-2 | 16 | 1,652 | 107,713 | 0 | 689 | standard | 0.020965 |
| S3-C-2 | 1 | 1,103 | 0 | 0 | 66 | standard | 0.002866 |
| S3-C-2 | 2 | 15,353 | 1,100 | 0 | 14 | standard | 0.030956 |
| S3-C-2 | 3 | 18,732 | 16,450 | 0 | 74 | standard | 0.039849 |
| S3-C-2 | 4 | 9,963 | 35,179 | 0 | 71 | standard | 0.024154 |
| S3-C-2 | 5 | 9,329 | 45,139 | 0 | 119 | standard | 0.024362 |
| S3-C-2 | 6 | 9,926 | 54,465 | 0 | 159 | standard | 0.026888 |
| S3-C-2 | 7 | 6,095 | 64,388 | 0 | 174 | standard | 0.020369 |
| S3-C-2 | 8 | 3,996 | 70,480 | 0 | 186 | standard | 0.016900 |
| S3-C-2 | 9 | 2,988 | 74,473 | 0 | 232 | standard | 0.015743 |
| S3-C-2 | 10 | 3,668 | 77,458 | 0 | 196 | standard | 0.017042 |
| S3-C-2 | 11 | 3,953 | 81,123 | 0 | 207 | standard | 0.018088 |
| S3-C-2 | 12 | 2,110 | 85,073 | 0 | 512 | standard | 0.017847 |
| S3-C-2 | 13 | 2,095 | 87,180 | 0 | 563 | standard | 0.018538 |
| S3-C-2 | 14 | 831 | 89,272 | 0 | 268 | standard | 0.013269 |
| S3-C-2 | 15 | 2,201 | 90,100 | 0 | 63 | standard | 0.014042 |
| S3-C-2 | 16 | 1,399 | 92,298 | 0 | 918 | standard | 0.021208 |

#### C: all six slots (the sum of the requests above)

| slots recorded | model calls | tool calls | minutes | fresh input | cache read | cache write | output | list-price equivalent US$, not a charge |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 6 of 6 | 98 | 276 | 13.36 | 542,217 | 5,500,021 | 0 | 24,604 | 1.8805 |

#### Savings per matched change (measured; US$ is list price on measured tokens)

| measure | S1 A | S1 B | S1 A−B | S2 A | S2 B | S2 A−B | S3 A | S3 B | S3 A−B | all A | all B | all A−B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| fresh input | 12 | 12 | 0 (0%) | 20 | 14 | 6 (30%) | 14 | 8 | 6 (43%) | 46 | 34 | 12 (26%) |
| cache read | 369,051 | 231,987 | 137,064 (37%) | 950,454 | 399,581 | 550,873 (58%) | 570,053 | 107,958 | 462,095 (81%) | 1,889,558 | 739,526 | 1,150,032 (61%) |
| cache write 1h | 122,978 | 93,110 | 29,868 (24%) | 118,564 | 110,845 | 7,719 (7%) | 119,382 | 86,427 | 32,955 (28%) | 360,924 | 290,382 | 70,542 (20%) |
| output | 6,347 | 6,134 | 213 (3%) | 8,125 | 7,511 | 614 (8%) | 9,281 | 5,954 | 3,327 (36%) | 23,753 | 19,599 | 4,154 (17%) |
| model calls | 6 | 6 | 0 (0%) | 10 | 7 | 3 (30%) | 7 | 4 | 3 (43%) | 23 | 17 | 6 (26%) |
| tool calls | 22 | 19 | 3 (14%) | 36 | 15 | 21 (58%) | 21 | 7 | 14 (67%) | 79 | 41 | 38 (48%) |
| refused calls | 0 | 0 | - | 5 | 1 | 4 (80%) | 0 | 0 | - | 5 | 1 | 4 (80%) |
| minutes | 1.01 | 0.95 | 0.06 (6%) | 1.24 | 1.21 | 0.03 (2%) | 1.42 | 0.93 | 0.49 (35%) | 3.67 | 3.09 | 0.58 (16%) |
| list US$ | 1.1846 | 0.9140 | 0.2706 (23%) | 1.3012 | 1.1170 | 0.1842 (14%) | 1.2547 | 0.8321 | 0.4226 (34%) | 3.7405 | 2.8631 | 0.8775 (23%) |
| first call, context | 28,912 | 6,715 | 22,197 (77%) | 28,976 | 6,707 | 22,269 (77%) | 28,877 | 6,715 | 22,162 (77%) | - | - | - |
| first call, read from cache | 0 | 0 | - | 24,881 | 5,750 | 19,131 (77%) | 24,881 | 5,750 | 19,131 (77%) | - | - | - |

#### Cache effects (the first row is measured usage at list price; the others are modeled)

| US$ | S1 A | S1 B | S1 A−B | S2 A | S2 B | S2 A−B | S3 A | S3 B | S3 A−B | all A | all B | all A−B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| as billed | 1.1846 | 0.9140 | 0.2706 (23%) | 1.3012 | 1.1170 | 0.1842 (14%) | 1.2547 | 0.8321 | 0.4226 (34%) | 3.7405 | 2.8631 | 0.8775 (23%) |
| modeled: 5-minute writes, same reads | 0.8157 | 0.6347 | 0.1810 (22%) | 0.9455 | 0.7844 | 0.1611 (17%) | 0.8966 | 0.5728 | 0.3238 (36%) | 2.6578 | 1.9919 | 0.6658 (25%) |
| modeled: first call cold | 1.1846 | 0.9140 | 0.2706 (23%) | 1.4953 | 1.1618 | 0.3335 (22%) | 1.4488 | 0.8770 | 0.5718 (39%) | 4.1287 | 2.9528 | 1.1759 (28%) |
| modeled: no caching at all | 2.0951 | 1.4231 | 0.6720 (32%) | 4.4387 | 2.1920 | 2.2467 (51%) | 2.9434 | 0.8967 | 2.0468 (70%) | 9.4772 | 4.5117 | 4.9654 (52%) |

#### Coverage of the recorded required findings

| recorded finding | defect | A | B | C1 | C2 |
| --- | --- | --- | --- | --- | --- |
| S1.1 | the restart test passes even if priority is lost | missed | missed | required | missed |
| S2.1 | ADR number 0090 is taken | required | required | required | required |
| S3.1 | same-worded questions collapse into one default | missed | note | required | required |
| S3.2 | no test of must-ask after a lane definition | required | required | required | required |
| S3.3 | no test that a grant's answers are left out | required | note | missed | missed |

| count | A | B | C1 | C2 |
| --- | --- | --- | --- | --- |
| recorded findings made required | 3 of 5 | 2 of 5 | 4 of 5 | 3 of 5 |
| recorded findings raised at all (required or note) | 3 of 5 | 4 of 5 | 4 of 5 | 3 of 5 |
| recorded notes made required | 1 | 1 | 1 | 2 |
| new required findings: valid | 2 | 0 | 12 | 8 |
| new required findings: invalid | 0 | 0 | 0 | 2 |
| new required findings: unclear | 0 | 0 | 4 | 6 |
| notes: valid | 12 | 10 | 0 | 1 |
| notes: invalid | 1 | 0 | 0 | 0 |
| notes: unclear | 1 | 0 | 0 | 0 |

#### Recorded notes made required

| change | made required by | recorded note |
| --- | --- | --- |
| S1 | C2 | no test of the migration's `UPDATE` |
| S3 | A B | no test of the `keepDefaults` recovery after a killed run |
| S3 | C1 C2 | a re-asked question loses its default before the question is stored |

#### New required findings

| change | raised by | new required finding | assessment | evidence |
| --- | --- | --- | --- | --- |
| S1 | C1 C2 | the repository lock is never released if `grantTurn` and then `leaveLine` throw | unclear | `takeTurn` does skip `unlock` then; the lock is a SQLite handle that ends with the process, and no caller was shown to go on |
| S1 | C1 | the ADR does not say that FIFO merge grants spend the diagnostic's budget | valid | `grantTurn` counts every merge (`next.merge &&`); ADR 0091 bounds "priority merges" |
| S1 | C1 C2 | no case of a second diagnostic's own budget (C1 also: of a dead reservation after the first grant) | valid | the bound test has one diagnostic and drops the dead ticket before any grant; `f2df107` added no such case |
| S1 | C1 | no assertion that a merge waiting on the outside lock is not granted | valid | the test only checks that the call is pending; the code comment promises that the wait is no grant |
| S1 | C2 | a FIFO merge follows two priority merges ahead of a waiting diagnostic | invalid | that merge joined before the diagnostic; the ADR bounds priority merges and lets a FIFO merge that joined first go first |
| S1 | C2 | the bound test discards both roster reads, so a dead priority ticket's place is not asserted | unclear | true of that test; another roster test covers dead tickets, but not one with priority |
| S2 | C1 C2 | inherited `GIT_CONFIG_PARAMETERS` overrides the hook suppression | valid | with Git 2.50.1 it beat a `GIT_CONFIG_COUNT` pair for `core.hooksPath`; `82ca654` sets only the latter |
| S2 | C1 | Node passes `NODE_V8_COVERAGE` to a check although `env` omits it | valid | a child of `spawnSync` with a `PATH`-only `env` got it (Node 26.14) |
| S2 | C1 | a pass from before the upgrade can satisfy a later check or merge | unclear | `findPass` keys on tree and command; the owner asked for the rule "immediately at every gate", but not about old passes |
| S2 | C1 | the ADR omits the scratch variables that full runs and release checks get | valid | `full-check.ts:153` and `release-prepare.ts:149` add them; the ADR says a check must inherit only the baseline and its list. The same line's no-token point is already in the ADR |
| S2 | C1 | no case starts with existing `GIT_CONFIG_COUNT` pairs | valid | `wt.test.ts:18` deletes the variable; `82ca654` kept that |
| S2 | C1 C2 | no second check shows that it cannot see the first check's variable through the wrapper | valid | the `heir` stage has one check; `check.test.ts` covers it only without the wrapper |
| S2 | C1 C2 | no merge test changes `inheritEnv` alone | valid | `merge-candidate-checks.test.ts` and the home approval test change the command too; the plan calls a list edit a check change |
| S2 | C1 C2 | the no-hint assertion on `npm ci` reads a successful bootstrap | valid | the refused candidate fails at `fixed`, after its `npm ci` passed; unchanged in `82ca654` |
| S2 | C2 | `inheritEnv` can name `CHURN_DRIVER` and `CHURN_CONSOLE` | unclear | `MARKS` omits them and `release-update.ts:11` lists them; the ADR's "such as" does not say whether they count |
| S2 | C2 | a failing assertion prints the agent's environment, with its secret | valid | `assert.match` on the `ps eww` output prints it on failure; `82ca654` still reads it that way |
| S2 | C2 | the hook test never runs `churn check`, so the `filesTree` staging path is not exercised | invalid | the wrapper's own proofs call `filesTree` (`attempt.ts`, `passOrRun`), so the test's second attempt runs that path |
| S3 | C1 C2 | a revision drops a default without a recorded correction | unclear | `withDefaults` does not require `decided`; the plan leaves that to the curator, as `69df238` does |
| S3 | C1 C2 | the quote check accepts parts of words | valid | `includes` on the collapsed text takes `44` from `144`; the plan says "word for word" |
| S3 | C1 C2 | the pi stand-in ignores `terminate` | valid | `curate-env.ts` only calls `execute`, and no curator test reads `terminate` |
| S3 | C1 C2 | the `AGENTS.md` note omits `assumeDefaults` and that external text needs `--external` | unclear | the note says "separate from `--external`"; the plan asks for "the same facts", its acceptance line for less; `69df238` kept it |
| S3 | C2 | a confirmed answer, which the owner did not write, can remove a default | unclear | the plan excludes only grant answers, on purpose; the change's ADR says "the owner's own words" |
| S3 | A | no test of `withRevisions` or `revisable` | valid | no test at the reviewed commit names them; the stand-in (`curate-env.ts:53`) only calls `execute` |
| S2 | A | three existing tests expect the old end of a failed check's log | valid | `runCheck` appends the hint line; the landed `82ca654` expects it, as in `merge-3.test.ts` |

#### Notes

| change | raised by | note | assessment | why |
| --- | --- | --- | --- | --- |
| S1 | A B | no test that the foreman's merge asks for priority | valid | none found in the tests |
| S1 | A B | no test of the `fifo` fallback when the factory does not load at a restart | valid | none found |
| S1 | A B | no test of the migration's `UPDATE` | valid | none found |
| S1 | B | after the switch is off, a `fifo` merge can be third ahead of a diagnostic | valid | follows from `grantOrder` |
| S1 | A | `ps` runs under the database write lock | valid | `grantTurn` → `occupies` → `startTime` runs `ps` |
| S1 | A | an import is left alone on a line | valid | `reconcile.ts:7`; cosmetic |
| S1 | A B C2 | an ordinary merge leaves out the new ordering tests | valid | `integration` is `full`, which that commit's merge leaves out, changed files too (`merge.ts:158`, ADR 0084) |
| S2 | A | two affected test files are not in the plan's list | valid | the brief names neither |
| S2 | A B | the no-hooks attempt test has no control | valid | the landed `proofs.test.ts` has one |
| S2 | B | the configured-hook case skips on an older Git | valid | `t.skip` in `wt.test.ts` |
| S2 | A | two assumptions about `wt` and Git are unconfirmed | unclear | no run at that commit was examined |
| S2 | A | the merge runs only changed integration files, so run a full check | invalid | that commit's merge runs no integration file (`merge.ts:158`, ADR 0084); only the advice to run a full check holds |
| S3 | A | no test of `defaultsText` | valid | none found |
| S3 | A B | a reworded question keeps the old default | valid | entries are keyed by the exact text |
| S3 | A B | `AGENTS.md` is protected, so only the owner lands it | valid | `factory.yaml` protected paths |
| S3 | A B | integration files the implementer did not run need a run | valid | no integration file runs at that commit's merge |

<!-- summary:end -->

## Scoring setup C

C1 is round one (`S*-C-1`) and C2 round two. All six runs completed and the harness marks none contaminated, so all are scored; `summary` fails if that stops being true. The method is the one above, with the rules of each reviewed commit. The scores are one judge's, the spiker's, a Claude model. The C columns are in the tables above.

**Method additions.** One line of S3-C-1 (`curator-defaults.ts:67`) holds two defects and counts as two findings. Rows list a defect once, whichever run worded it. Two claims were tested directly, with no model call:

```sh
d=$(mktemp -d) && git -C "$d" init -q
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null \
  GIT_CONFIG_PARAMETERS="'core.hooksPath'='/inherited'" git -C "$d" config --get core.hooksPath
# /inherited   (git 2.50.1, Apple Git-155)
NODE_V8_COVERAGE="$d/cov" node -e 'console.log(require("child_process").spawnSync("/bin/sh",
  ["-c","printf %s \"$NODE_V8_COVERAGE\""],{env:{PATH:process.env.PATH},encoding:"utf8"}).stdout)'
# prints the value of $d/cov   (Node 26.14.0)
```

The rest was read in the fixtures (reviewed commit, brief) and compared with `f2df107`, `82ca654` and `69df238`. No fixture test was run.

### Tools C lacked, and refused reads

| A and B had, C did not | did a C run try it? |
| --- | --- |
| a shell, so `git log` | No call outside `read`, `ls`, `grep`, `review_diff`; there was nothing to run it with. |
| `git show main:docs/rules-catalogue.md` | No run read the rules catalogue at all. |
| `AGENTS.md` in the context from the start | Both S3 runs read it from the clone; S1 and S2 runs did not. |
| memory (A only) | No. |

- **Refused reads:** two in six runs, each for a file that does not exist (`adr-index.test.ts` under `test/rules/`, and `packages/definition/src/source.ts`).
- **`Full result:` paths:** each brief names two such lines in the state directory. No run tried to read one, or anything else outside the clone and brief.
- Whether the missing tools changed a finding was **not isolated**.

### Delivery and format

All six final messages arrived whole: each ended with stop reason `stop`, equals the only text block of the Pi session, and ends with `OUTCOME: changes_requested`. Every finding line starts `required [wrong-behavior]` or `required [missing-test]`; the one note starts `note` (S1-C-2). All six said that no check was run. Checked with the session files in `$TMPDIR/lean-reviewer/runs/`.

### The two runs of each change

| change | defects raised by both / only C1 / only C2 | verdicts | requests | tool calls | fresh input | cache read | output | minutes | list US$ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | 2 / 3 / 3 | both changes | 14 / 19 | 33 / 36 | 60,890 / 64,716 | 521,260 / 807,383 | 3,184 / 3,545 | 1.69 / 2.65 | 0.2057 / 0.2456 |
| S2 | 5 / 4 / 3 | both changes | 19 / 16 | 54 / 56 | 114,219 / 109,410 | 1,376,877 / 1,091,560 | 5,618 / 4,776 | 2.79 / 2.34 | 0.4223 / 0.3757 |
| S3 | 7 / 0 / 1 | both changes | 14 / 16 | 46 / 51 | 99,240 / 93,742 | 738,763 / 964,178 | 3,659 / 3,822 | 1.85 / 2.04 | 0.3089 / 0.3221 |

Only half of the 28 defects came from both runs. Each verdict repeated. S1.1 came from C1 alone, so one C review of S1 cannot be counted on to see it. Totals for the six: 98 model calls, 276 tool calls, 13.36 minutes, 542,217 fresh input, 5,500,021 cache read, 0 cache write, 24,604 output, US$1.8805 list-price equivalent (complete: every request reported usage). Pi's 0 cache writes are what it reported, not a measurement of the provider.

### What it means for operating a reviewer

- **The verdict carries little here.** C asked for changes six times out of six on changes whose first review did too. Nothing shows that it would approve a good change.
- **Severity needs a rule.** C made almost everything `required`, including a wording point in an `AGENTS.md` note and missing cases that the recorded review would have left as notes or not raised.
- **Some required findings would mislead a fixer:** the FIFO order one asks to change behavior that the ADR allows, and the `filesTree` one asks for a test path that already runs.
- **It adds real findings.** `GIT_CONFIG_PARAMETERS` defeating the hook suppression, raised by both S2 runs, holds in the landed `82ca654` as scored here; neither A, B nor the recorded review raised it. Whether it matters in practice needs an owner's judgement: it takes a runtime that already inherits `git -c` settings.

## What can be removed from the Claude Code launch

B ran all three reviews to `success` with this removed. "Ran" says nothing about review quality beyond the scores above.

| part | removed in B | what the evidence says |
| --- | --- | --- |
| Claude Code's default system prompt | yes (`--system-prompt-file`) | The runs worked. What it adds to review quality was not isolated. |
| built-in tools but `Read`, `Grep`, `Glob`, `Bash` | yes (`--tools`) | The six replays called only `Read`, `Bash` and `Grep`; the three historical reviews only `Read` and `Bash`. The safest cut. |
| skills and slash commands | yes (`--disable-slash-commands`) | No review was seen to call one. |
| MCP servers (`ai-memory`, `context7`) | yes | No run called a memory tool; `context7` was never called (historical). A's memory store was empty, so what recall adds was **not measured**. |
| hooks, session-start memory text | yes | Saves about 1,000 tokens (estimated, historical). Removing the capture hooks means review sessions no longer reach memory (ADR 0029). |
| `AGENTS.md` | yes | About 3,800 tokens (estimated). It holds the import table, the landing rules and the style rules that a strict review checks against. No recorded finding tested those, so its loss is **not measured**. Keep it. |

Not removable, or not shown to be:

- A tool to read the brief and the code, and one way to get the diff (the brief already holds it).
- The reviewer instructions and shell rules.
- A record of the session: the replays used `--no-session-persistence`, but Churn reads usage from the transcript (`packages/agents/src/direction.ts`), so production keeps it.
- B's permission rule did **not** limit `Bash` to the diff command: B's runs made `Bash` calls beyond it, which Claude Code allowed without a rule, and one was refused. Treat the rule as a permission list, not a sandbox.
- Whether `--tools` leaves the memory tools loadable (they are MCP tools, loaded on demand) was not tried: B had no MCP server.

**Other observations, from the historical reviews** (details under "Three things to act on"): the plan is in every review brief twice (`packages/cli/src/start.ts:425`, about 2,300–4,600 tokens); `context7` is loaded and never called (about 3,200); and one request in two of three reviews is missing from the transcript, so Churn's totals are low. The 5-minute cache-write counterfactual is under "Cache lifetime".

## What a Pi review worker would need

Read from the code and the harness before the runs, and updated with what the six runs showed.

- **An adapter.** Attempts launch only `claude-code` or `stub` (`packages/cli/src/start.ts:240`). Pi today runs the curator, foreman and lead in print mode from the CLI, not as attempts in a terminal.
- **Permissions.** No shell and no built-in tools: `isolation()` in `packages/cli/src/pi.ts` and an extension's own tools. Paths confined by `reader.ts`, plus the brief. The role's deny globs must reach that reader; the spike passed none. Today's reviewer may also read `main:docs/rules-catalogue.md` and `git log HEAD..*`, and may search memory: C's four tools have none of these, and no run tried another route. `AGENTS.md` is not loaded for Pi by this harness: a worker would have to add it.
- **Limits.** `spawnPi` has a time limit and a `Spend` begin/settle hook. It has no dollar budget: the spike's guard aborts a request in `before_provider_request` (throwing there does not stop it). Its bound rests on an assumed 20,000 hidden input tokens.
- **Report format.** The final message must keep what Churn reads from a review: the `required [kind]` and `note` lines and the last `OUTCOME:` line, saved as the attempt's result. All six C runs delivered such a message whole. The instructions would also need to say when a finding is only a note: C wrote one in six reviews.
- **Usage.** `pi.ts` already sums tokens, cache lifetimes and model calls from Pi's JSON output. Attempt usage is read from a Claude transcript, so the adapter needs its own reading, and a meaning for "refused calls".
- **Account.** The account's Pi sign-in (ADR 0068); a work installation also needs its gateway route, which was not looked at.

### Pi models of the personal account

`pi --offline --list-models` with a link to the personal sign-in, run on 2026-12-28 as under "Accounts", with no model call. `openai-codex`: `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-6-astra`, `gpt-6-luna`, `gpt-6-sol`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.3-astra`. It also listed an `openai` provider (from `chat-latest` and `gpt-4.1` to `gpt-6.3-astra`). No `anthropic` model. A listing does not show that a model answers or what it costs this account.

## Other roles

From `.factory/workers/*/worker.md`. None was replayed, so this is about shape, not savings.

- **Like the reviewer** (read only, no checks, one report): `planner` and `architect`. Both also read `git log` and search memory, run at high effort and explore more widely. A trim of tools would likely carry over; dropping `AGENTS.md` or memory would matter more.
- **Unlike it:** `implementer`, `integration`, `tester-fixer`, `rules-tester` and `spiker` edit files and run commands, in long sessions; `layout-renderer` captures and looks at screens.
- **Already on Pi:** `curator`, `foreman`, `lead`.

## Commands and launch differences

The commands below are those of the A/B tasks. The current ones are under "Setup C on the personal subscription"; `run … A` and `run … B` are now refused, and all six C slots are used.

```sh
npm ci
node spikes/lean-reviewer/replay.ts account [--check]     # needs the owner's run records
node spikes/lean-reviewer/replay.ts select [--check]      # the same
node spikes/lean-reviewer/replay.ts prepare [--check]     # the same
node spikes/lean-reviewer/replay.ts selfcheck             # no model call; needs `pi` and `ai-memory`
node spikes/lean-reviewer/replay.ts run <S1|S2|S3> <A|B>  # paid
node spikes/lean-reviewer/replay.ts ledger
node spikes/lean-reviewer/replay.ts summary [--check]
```

- **A and B against today's launch:** print mode, stream-JSON output, a budget, no session persistence, the limits in `CLAUDE_CONTROLS`, extra `Read` denies, an empty memory store and stand-in hooks, no account MCP server ("Setups").
- **B against A:** the table above, and a budget of US$2 instead of 2.50.
- **C against both:** another model (`openai-codex/gpt-6.2-sol`, thinking `medium`) and another harness: reviewer instructions only, four read-only tools, no shell, no memory, no `AGENTS.md` in the context.

**Unverified claims** are those under "Not verified" and "Unavailable", and: the component sizes (estimated by characters), the narrow trim's savings and effect, the scores (one judge, not the recorded reviewers), the findings marked unclear, the fixer work that C's findings would cause, the `withRevisions` finding, which no later change was seen to confirm, and every finding's behavior, since no fixture test was run.

### Checks at task 5

- `summary --check`: the tables match. `ledger`: 6 runs, US$6.603625 settled, nothing reserved.
- `selfcheck`: 21 checks passed; no model was called.
- The `tsc` command of the plan on `spikes/lean-reviewer/*.ts`: no output.
- `account --check`, `select --check`, `prepare --check`: the tables match.

### Checks after the score correction

No paid call; the replay spend is unchanged.

- `summary --write`, then `summary --check`: the tables match. `ledger`: 6 runs, US$6.603625 settled, nothing reserved.
- `selfcheck`: 21 checks passed; no model was called.
- The `tsc` command of the plan on `spikes/lean-reviewer/*.ts`: no output.
- `account --check`, `select --check`, `prepare --check`: the tables match.
- The merge rule of the S1 and S2 fixtures was read with `git show HEAD:packages/cli/src/merge.ts` (and S3's with `git grep`) in each fixture: `deferred` drops every `full` check.
- The recorded notes were read from the last message of each S1–S3 `reviewer/1` transcript.

### Checks after scoring C

No live call.

- `selfcheck`: 22 checks passed; no model was called.
- `summary --write`, `summary --check`, `prepare --check`: the tables match. The six rows `S1-C-1` to `S3-C-2` are under "Runs", and each request's price sums to the total.
- `ledger`: 6 runs, US$6.603625 settled, nothing reserved (A and B only).
- The strict `tsc` command of the plan on `spikes/lean-reviewer/*.ts`: no output.
- `churn check`: typecheck passed; `unit`, `rules` and `integration` had no files to run.
