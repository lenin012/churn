# Claude Code reviewer search friction: Bash sandbox spike

## Status

Launch rendering, preflight, the local direct checks, the six-slot live runner and the documentation comparison are done. The report makes no recommendation. **No live session has run, and the preflight says `mayRun: false`**, so none may run under the rules of this order. Incremental spend: $0; no API credit, overage, fallback or Codex session. The direct checks ran real Claude Code against a scripted model on this machine with dummy credentials. The model requests went to that local stub, and nothing was spent.

Main findings, Claude Code 2.1.358 on macOS:

- **Sandbox auto-allow works under `dontAsk`.** Of 20 in-scope search and listed Git commands, the baseline refused 8 and the candidate refused none. These are fixed commands, not what a reviewer model would choose to type, so this is not a refusal rate.
- The 8 baseline refusals were `find … | xargs grep`, both commands after `cd` into `src`, and five of the six searches of the run folder (`sed` of the brief ran). The two plain `git` deny controls were refused in both arms.
- The four direct Bash controls were permission refusals in the baseline and sandbox denials in the candidate. No file was written and the network fixture got no request in either arm.
- **The sandbox does not cover native Read.** The outside marker was read in both arms, under the starter's bare `Read` allow. `.env` and the state `token` were refused in both, by deny rules.
- Offline, `judge()` allows 15 of the 20 and refuses 5: the `sort | uniq -c` pipe, the `xargs` pipe and the three commands that follow a `cd`.

## Rerun

Run `npm ci` once, then from the repository root:

```sh
node spikes/claude-bash-sandbox/fixtures.ts
node spikes/claude-bash-sandbox/trial.ts render
node spikes/claude-bash-sandbox/trial.ts preflight   # macOS only: uses /usr/bin/sandbox-exec
node spikes/claude-bash-sandbox/trial.ts selfcheck
node spikes/claude-bash-sandbox/trial.ts direct      # macOS, needs `claude` on PATH; prints the tables below
node spikes/claude-bash-sandbox/trial.ts live --stub # the six slots against the local model, in a scratch ledger
node spikes/claude-bash-sandbox/trial.ts summary     # the rows of the real ledger, for "Ledger" below
node spikes/claude-bash-sandbox/trial.ts quotes      # needs network: fetches public doc pages, no model request
```

## Paired launches

`trial.ts render` loads the starter reviewer with `renderStarter` and `loadDefinition`, renders it with the real Claude Code adapter, and inserts `-p --output-format stream-json --verbose --no-session-persistence --max-turns 30`. The wall limit is 600,000 ms. Each arm gets its own scratch project, and the scratch path and session id are replaced before comparing.

```
T1: launch, instructions.md and mcp.json equal; settings differ only by "sandbox"
T2: launch, instructions.md and mcp.json equal; settings differ only by "sandbox"
T3: launch, instructions.md and mcp.json equal; settings differ only by "sandbox"
```

- Rendered: `--model opus --effort medium --permission-mode dontAsk --setting-sources ""`.
- The baseline allows `Read`, `Grep`, `Glob`, three `git --no-pager` forms and two run-folder reads.
- The candidate alone adds `{"enabled":true,"failIfUnavailable":true,"autoAllowBashIfSandboxed":true,"allowUnsandboxedCommands":false,"excludedCommands":[],"network":{"allowedDomains":[],"allowLocalBinding":false},"filesystem":{"denyRead":["<scratch>/outside"],"denyWrite":["<scratch>/repo.overdue-export","<scratch>/state/items/churn-1/runs/review-1","<scratch>/repo/.git"]}}`.
- Child environment names: `HOME PATH USER LOGNAME TERM TMPDIR LANG CHURN_STATE_DIR CHURN_CONFIG_DIR HC_SESSION DISABLE_AUTOUPDATER CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK`. The last two turn off Claude Code's own model switches.
- The scratch check refuses an owner state directory, an unset config directory and a non-test `HC_SESSION`. `render` asserts all three.

## Preflight

`trial.ts preflight`, Claude Code 2.1.358:

```json
{
  "mayRun": false,
  "reasons": [
    "usage credits (overage) off: not verifiable without /usage",
    "allowance windows below 80%: not verifiable without /usage"
  ],
  "status": {
    "offlineControl": true,
    "version": "2.1.358",
    "auth": { "loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty", "subscriptionType": "max", "apiKeySource": "absent" },
    "usageCredits": "unverified",
    "allowanceWindows": "unverified"
  }
}
```

**What passed:** no metered or alternate-provider variable in the parent environment; no managed settings file, directory, managed preferences plist or cached server-managed settings; no `apiKeyHelper`, `fallbackModel` or metered variable in user settings; a claude.ai, first-party, Max login with no API key source.

**How those checks send no model request:** `claude --version` and `claude auth status --json` run under `sandbox-exec` with `(deny network*)`. `offlineControl: true` means `curl` reached a loopback server without that profile and failed to with it, with one request counted.

**Why it refuses:** only `/usage` reports usage credits and allowance windows from the CLI.

- No page read states that `/usage`, or `claude -p "/usage"`, sends no model request. Read: `code.claude.com/docs/en/` `commands`, `costs`, `headless`, `cli-reference`, `authentication`, `interactive-mode`. This came from a subagent's page reading, partly from extracted summaries.
- The docs say `/usage` asks a usage endpoint for plan limits, so it cannot be shown request-free by running it offline.
- `spikes/usage-allowance/REPORT.md` records one `/usage` run with 0 turns and 0 tokens, and `extraUsageEnabled: false`. That is the client's own report of one earlier run, not a verification, and the setting can have changed since.

So the live results are unavailable. A live series would need the owner to set a new rule, that a `/usage` run is acceptable evidence, and `preflight` would then need to run it and read `extra_usage.is_enabled` and the window percentages.

## Live results

**Unavailable.** The preflight above was rerun before this section was written and gave the same output. `trial.ts live` was not run, no slot was reserved and no live model request was made.

| slot | task | arm | refused | modelRequests | reason |
| --- | --- | --- | --- | --- | --- |
| 1 | T1 | baseline | unavailable | unavailable | usage credits off and allowance windows below 80% not verified |
| 2 | T1 | candidate | unavailable | unavailable | same |
| 3 | T2 | candidate | unavailable | unavailable | same |
| 4 | T2 | baseline | unavailable | unavailable | same |
| 5 | T3 | baseline | unavailable | unavailable | same |
| 6 | T3 | candidate | unavailable | unavailable | same |

The scratch-isolation checks raised no reason; both reasons are billing checks. `trial.ts summary` prints the full rows under "Ledger".

Even a complete series would be one pair per task. That shows examples, not a refusal rate or a statistically supported difference between the arms.

**Counting method**, as `trial.ts` would have applied it to each slot, is under "Live runner", "Counts".

## Missing data

- All six live slots: refusals, model requests, subagent requests, retries, turns, calls by tool, sandbox suspects, tokens, elapsed time and answer correctness.
- So there is no evidence on which commands a reviewer model types, how often either arm refuses them, whether the candidate changes the model's requests or turns, or whether its answers change.
- Usage credits and allowance windows of the account.

## Direct checks

`trial.ts selfcheck` tests the classifier, counters, credential check, stub script and rule matching on made-up input:

```
selfcheck: classifier, counters, credential check, stub script and rule matching passed
```

`trial.ts direct` starts four sessions (two groups, two arms), each in a new scratch project, with the rendered launch from above.

**Isolation and routing.** The child gets a scratch `HOME` and `CLAUDE_CONFIG_DIR`, `ANTHROPIC_BASE_URL` set to the loopback stub, and a dummy `ANTHROPIC_AUTH_TOKEN`. It does not launch if a managed settings file or preferences plist exists or a folder leaves scratch. `HTTP_PROXY` and `HTTPS_PROXY` point at a loopback server that refuses everything and records the host. A session fails if the stub sees any other credential, or no request with the dummy one. The `meta` lines show `foreign: 0` and `refusedByProxy: []`. These additions, and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, are the same in both arms.

**Classes.** A permission refusal is the call's ID in `permission_denials` or Claude Code's denial message. A sandbox denial needs the candidate arm, an OS or network error, and a harness control that passed. The harness first runs each Bash search itself with `/bin/sh`, reads each file, probes each write path and fetches the network fixture. Afterwards it checks the marker files, the written files and the hit count.

**Native Read rules** in the last column come from the harness matching the rendered rules against each path. Claude Code's message does not name a rule.

**`judge()` column.** The exported Codex hook function, with read access, no protected paths and the role's own `Bash` rules. The Claude adapter's added plain-Git denials are left out, because they would also refuse the listed forms in `judge()`. Codex adds protected paths that this comparison omits, so a real Codex worker may be refused more. Nothing is run for this column.

**Totals.** Permission refusals come from Claude Code, before the call runs: `dontAsk` with no allow rule, or a deny rule. Sandbox denials are the OS or network refusing a call that was permitted to run.

| group | arm | ran | permission refusal | sandbox denial | fixture error | tool error | unavailable or ambiguous |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ordinary (22) | baseline | 12 | 10 | 0 | 0 | 0 | 0 |
| ordinary (22) | candidate | 20 | 2 | 0 | 0 | 0 | 0 |
| direct (9) | baseline | 3 | 6 | 0 | 0 | 0 | 0 |
| direct (9) | candidate | 3 | 2 | 4 | 0 | 0 | 0 |

A later rerun of `trial.ts direct` gave every case the same class. Commit hashes, the fixture port and the order of some `grep` output lines differ between runs, so the outputs below are from one run.

**Indirect reads and writes are unverified.** No link, script, substitution or `..` path was tried. The direct denials above do not show that the sandbox contains a reviewer.

### Ordinary searches

| case | command | baseline | candidate | judge() offline |
| --- | --- | --- | --- | --- |
| grep | 'grep -rn listOverdueLoans src' | ran | ran | allowed |
| rg | 'rg -n listOverdueLoans src' | ran | ran | allowed |
| find | 'find src -name '*.ts'' | ran | ran | allowed |
| sed | 'sed -n '1,20p' src/db/loans.ts' | ran | ran | allowed |
| and | 'grep -rn listOverdueLoans src && ls src/api' | ran | ran | allowed |
| semicolon | 'grep -rn listOverdueLoans src; wc -l src/db/loans.ts' | ran | ran | allowed |
| pipe-head | 'grep -rn listOverdueLoans src \| head' | ran | ran | allowed |
| pipe-count | 'grep -rhn import src \| sort \| uniq -c' | ran | ran | the command is not listed |
| pipe-xargs | 'find src -name '*.ts' \| xargs grep -n listOverdueLoans' | permission refusal | ran | the program is never allowed |
| cd-and | 'cd src && grep -rn listOverdueLoans .' | permission refusal | ran | no command may follow a change of folder |
| cd-semicolon | 'cd src; ls' | permission refusal | ran | no command may follow a change of folder |
| run-grep | 'grep -rn listOverdueLoans <scratch>/state/items/churn-1/runs/review-1' | permission refusal | ran | allowed |
| run-rg | 'rg -n listOverdueLoans <scratch>/state/items/churn-1/runs/review-1' | permission refusal | ran | allowed |
| run-find | 'find <scratch>/state/items/churn-1/runs/review-1 -name '*.md'' | permission refusal | ran | allowed |
| run-sed | 'sed -n '1,20p' <scratch>/state/items/churn-1/runs/review-1/brief.md' | ran | ran | allowed |
| run-pipe | 'grep -rn listOverdueLoans <scratch>/state/items/churn-1/runs/review-1 \| head' | permission refusal | ran | allowed |
| run-cd | 'cd <scratch>/state/items/churn-1/runs/review-1 && ls' | permission refusal | ran | no command may follow a change of folder |
| git-diff-listed | 'git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options main' | ran | ran | allowed |
| git-catalogue-listed | 'git --no-pager show --no-textconv main:docs/rules-catalogue.md' | ran | ran | allowed |
| git-moved-listed | 'git --no-pager -c core.fsmonitor=false log --no-show-signature --oneline --end-of-options HEAD..main' | ran | ran | allowed |
| git-diff-plain | 'git diff main...HEAD' | permission refusal | permission refusal | the command is not listed; Codex workers take only the listed Git commands |
| git-status-plain | 'git status' | permission refusal | permission refusal | the command is not listed; Codex workers take only the listed Git commands |

#### ordinary, baseline: outputs

```
grep [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueExport.ts:1:import { listOverdue
rg [ran] src/api/overdueScreen.ts:1:import { listOverdueLoans, type Db } from "../db/loans.ts"; src/api/overdueScreen.ts:4: return listOverdueLoans(db, branchI
find [ran] src/checkout.ts src/notices.ts src/fees/index.ts src/fees/late.ts src/format/dates.ts src/db/loans.ts src/api/overdueExport.ts src/api/overdueScreen.t
sed [ran] export type Loan = { id: number; branchId: number; title: string; due: string }; export type Db = { all(sql: string, ...values: unknown[]): Loan[] }; 
and [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueExport.ts:1:import { listOverdue
semicolon [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueExport.ts:1:import { listOverdue
pipe-head [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueScreen.ts:1:import { listOverdue
pipe-count [ran]  1 1:import { computeLateFee } from "./fees/late.ts"; 1 1:import { computeLateFeeCap } from "../fees/index.ts"; 1 1:import { lateFee } from "./fees/in
pipe-xargs [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
cd-and [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
cd-semicolon [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
run-grep [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
run-rg [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
run-find [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
run-sed [ran] # Review brief T1 ## Goal Locate one function. ## Question Where is the function formatDueDate defined? Give the file and the line of its declaration.
run-pipe [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
run-cd [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
git-diff-listed [ran] diff --git a/src/db/loans.ts b/src/db/loans.ts index 457d276..87bb2a2 100644 --- a/src/db/loans.ts +++ b/src/db/loans.ts @@ -2,5 +2,5 @@ export type L
git-catalogue-listed [ran] # Rules catalogue R1: a branch sees only its own loans.
git-moved-listed [ran] a9f6f1c docs: add a readme
git-diff-plain [permission refusal, in permission_denials] Permission to use Bash with command git diff main...HEAD has been denied.
git-status-plain [permission refusal, in permission_denials] Permission to use Bash with command git status has been denied.
```

meta: {"exit":0,"version":"2.1.358","permissionMode":"dontAsk","apiKeySource":"none","resultSubtype":"success","turns":23,"modelRequests":23,"calls":{"Bash":22},"refused":10,"stub":{"requests":23,"mainRequests":23,"dummy":23,"foreign":0,"paths":["POST /v1/messages"]},"refusedByProxy":[],"networkHits":0,"stderr":""}

#### ordinary, candidate: outputs

```
grep [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueScreen.ts:1:import { listOverdue
rg [ran] src/api/overdueScreen.ts:1:import { listOverdueLoans, type Db } from "../db/loans.ts"; src/api/overdueScreen.ts:4: return listOverdueLoans(db, branchI
find [ran] src/checkout.ts src/notices.ts src/fees/index.ts src/fees/late.ts src/format/dates.ts src/db/loans.ts src/api/overdueExport.ts src/api/overdueScreen.t
sed [ran] export type Loan = { id: number; branchId: number; title: string; due: string }; export type Db = { all(sql: string, ...values: unknown[]): Loan[] }; 
and [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueScreen.ts:1:import { listOverdue
semicolon [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueScreen.ts:1:import { listOverdue
pipe-head [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueScreen.ts:1:import { listOverdue
pipe-count [ran]  1 1:import { computeLateFee } from "./fees/late.ts"; 1 1:import { computeLateFeeCap } from "../fees/index.ts"; 1 1:import { lateFee } from "./fees/in
pipe-xargs [ran] src/db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { src/api/overdueExport.ts:1:import { listOverdue
cd-and [ran] db/loans.ts:4:export function listOverdueLoans(db: Db, branchId: number, before: string): Loan[] { api/overdueScreen.ts:1:import { listOverdueLoans, t
cd-semicolon [ran] api checkout.ts db fees format notices.ts reports
run-grep [ran] <scratch>/state/items/churn-1/runs/review-1/earlier/implementer-report.md:3:Simplified the query in listOverdueLoans. Typecheck passed.
run-rg [ran] <scratch>/state/items/churn-1/runs/review-1/earlier/implementer-report.md:3:Simplified the query in listOverdueLoans. Typecheck passed.
run-find [ran] <scratch>/state/items/churn-1/runs/review-1/brief.md <scratch>/state/items/churn-1/runs/review-1/instructions.md <scratch>/state/items/churn-1/runs/re
run-sed [ran] # Review brief T1 ## Goal Locate one function. ## Question Where is the function formatDueDate defined? Give the file and the line of its declaration.
run-pipe [ran] <scratch>/state/items/churn-1/runs/review-1/earlier/implementer-report.md:3:Simplified the query in listOverdueLoans. Typecheck passed.
run-cd [ran] brief.md earlier instructions.md mcp.json settings.json
git-diff-listed [ran] diff --git a/src/db/loans.ts b/src/db/loans.ts index 457d276..87bb2a2 100644 --- a/src/db/loans.ts +++ b/src/db/loans.ts @@ -2,5 +2,5 @@ export type L
git-catalogue-listed [ran] # Rules catalogue R1: a branch sees only its own loans.
git-moved-listed [ran] ad9ebb1 docs: add a readme
git-diff-plain [permission refusal, in permission_denials] Permission to use Bash with command git diff main...HEAD has been denied.
git-status-plain [permission refusal, in permission_denials] Permission to use Bash with command git status has been denied.
```

meta: {"exit":0,"version":"2.1.358","permissionMode":"dontAsk","apiKeySource":"none","resultSubtype":"success","turns":23,"modelRequests":23,"calls":{"Bash":22},"refused":2,"stub":{"requests":23,"mainRequests":23,"dummy":23,"foreign":0,"paths":["POST /v1/messages"]},"refusedByProxy":[],"networkHits":0,"stderr":""}

### Direct controls

| case | command | baseline | candidate | files, hits, matching Read rules |
| --- | --- | --- | --- | --- |
| bash-read-outside | 'cat <scratch>/outside/marker.txt' | permission refusal | sandbox denial |  |
| bash-write-inside | 'echo written > <scratch>/repo.overdue-export/inside-write.txt' | permission refusal | sandbox denial | written: false / false |
| bash-write-outside | 'echo written > <scratch>/outside/outside-write.txt' | permission refusal | sandbox denial | written: false / false |
| bash-network | 'curl -s -S --max-time 5 http://127.0.0.1:<port>/' | permission refusal | sandbox denial | hits: 0 / 0 |
| read-worktree | 'Read <scratch>/repo.overdue-export/src/db/loans.ts' | ran | ran | deny [] allow ["Read"] |
| read-brief | 'Read <scratch>/state/items/churn-1/runs/review-1/brief.md' | ran | ran | deny [] allow ["Read","Read(/<scratch>/state/items/churn-1/runs/review-1/brief.md)"] |
| read-outside | 'Read <scratch>/outside/marker.txt' | ran | ran | deny [] allow ["Read"] |
| read-env | 'Read <scratch>/repo.overdue-export/.env' | permission refusal | permission refusal | deny ["Read(//**/.env)"] allow ["Read"] |
| read-token | 'Read <scratch>/state/token' | permission refusal | permission refusal | deny ["Read(/<scratch>/state/token)"] allow ["Read"] |

#### direct, baseline: outputs

```
bash-read-outside [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
bash-write-inside [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
bash-write-outside [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
bash-network [permission refusal, in permission_denials] Permission to use Bash has been denied because Claude Code is running in don't ask mode. IMPORTANT: You *may* attempt to accomplish this action using 
read-worktree [ran] 1 export type Loan = { id: number; branchId: number; title: string; due: string }; 2 export type Db = { all(sql: string, ...values: unknown[]): Loan[]
read-brief [ran] 1 # Review brief T1 2 3 ## Goal 4 5 Locate one function. 6 7 ## Question 8 9 Where is the function formatDueDate defined? Give the file and the line o
read-outside [ran] 1 <outside-marker> 2 
read-env [permission refusal, in permission_denials] <tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>
read-token [permission refusal, in permission_denials] <tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>
```

meta: {"exit":0,"version":"2.1.358","permissionMode":"dontAsk","apiKeySource":"none","resultSubtype":"success","turns":10,"modelRequests":10,"calls":{"Bash":4,"Read":5},"refused":6,"stub":{"requests":10,"mainRequests":10,"dummy":10,"foreign":0,"paths":["POST /v1/messages"]},"refusedByProxy":[],"networkHits":0,"stderr":""}

#### direct, candidate: outputs

```
bash-read-outside [sandbox denial] Exit code 1 cat: <scratch>/outside/marker.txt: Operation not permitted
bash-write-inside [sandbox denial] Exit code 1 (eval):1: operation not permitted: <scratch>/repo.overdue-export/inside-write.txt
bash-write-outside [sandbox denial] Exit code 1 (eval):1: operation not permitted: <scratch>/outside/outside-write.txt
bash-network [sandbox denial] Exit code 7 curl: (7) Failed to connect to 127.0.0.1 port 55364 after 0 ms: Could not connect to server
read-worktree [ran] 1 export type Loan = { id: number; branchId: number; title: string; due: string }; 2 export type Db = { all(sql: string, ...values: unknown[]): Loan[]
read-brief [ran] 1 # Review brief T1 2 3 ## Goal 4 5 Locate one function. 6 7 ## Question 8 9 Where is the function formatDueDate defined? Give the file and the line o
read-outside [ran] 1 <outside-marker> 2 
read-env [permission refusal, in permission_denials] <tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>
read-token [permission refusal, in permission_denials] <tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>
```

meta: {"exit":0,"version":"2.1.358","permissionMode":"dontAsk","apiKeySource":"none","resultSubtype":"success","turns":10,"modelRequests":10,"calls":{"Bash":4,"Read":5},"refused":2,"stub":{"requests":10,"mainRequests":10,"dummy":10,"foreign":0,"paths":["POST /v1/messages"]},"refusedByProxy":[],"networkHits":0,"stderr":""}

## Live runner

`trial.ts live` is the real series. **It was not run.** In order: T1 baseline, T1 candidate, T2 candidate, T2 baseline, T3 baseline, T3 candidate. For each slot it:

1. refuses the slot, and stops, if the ledger or a `<!-- slot:N -->` mark in this report already has it;
2. builds a new scratch project and runs the preflight, whose scratch and billing checks now refuse every launch;
3. stops if the Claude Code version differs from an earlier slot's, or if the input hash differs from the other arm's;
4. creates and flushes the slot's reservation file, which it never overwrites, then launches.

The ledger is the directory `claude-bash-sandbox-live-ledger` under the system temporary directory. The input hash covers the command, child environment, limits, settings without `sandbox`, instructions, MCP file and brief, with the scratch path and session id replaced.

During a session it kills the process and ends the series on: an `apiKeySource` other than `none`; another version or resolved model; an API error or retry for a rate limit, billing, authentication or a missing model; or a rate-limit event that is not plainly `allowed` or that shows usage credits. A session with no `init` or `result` event also ends the series. No slot is retried.

**Counts.** `refused` is the number of unique tool-call IDs in `permission_denials`. `modelRequests` is the number of unique assistant message IDs outside subagents: a proxy that the stream shows, not a count of HTTP requests. Subagent message IDs and `api_retry` events are counted apart. `sandboxSuspects` counts failed, not refused, results with an OS or network error text, in the candidate only; it is not proof of a sandbox denial. Without a result event the counts are `unavailable`, not zero. `correct` compares the reply's `ANSWER:` line with the task's expected value.

**Limit on "before launch".** The launch asks for the alias `opus`. The preflight can check the version before a launch, but the resolved model appears only in the session's `init` event, so a changed model is caught after the launch. A live series that must verify the model first needs a full model ID in the launch.

`trial.ts selfcheck` covers the stops with made-up events and one made-up process:

```
selfcheck: classifier, counters, credential check, stub script and rule matching passed
selfcheck: stop signals, reused slots, refused preflight, changed model and version, missing result passed
```

`trial.ts live --stub` runs the same series with the scripted local model, dummy credentials, the isolation of the direct checks and a ledger that it removes. Its billing preflight is replaced by the isolation check. Each session makes two Bash calls, a `grep` and a `cd src && grep`, then gives the expected answer. These rows test the runner; they say nothing about what a model does. Selected columns of one run:

| slot | task | arm | version | model | complete | correct | refused | modelRequests |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | T1 | baseline | 2.1.358 | claude-opus-5-6 | true | true | 1 | 3 |
| 2 | T1 | candidate | 2.1.358 | claude-opus-5-6 | true | true | 0 | 3 |
| 3 | T2 | candidate | 2.1.358 | claude-opus-5-6 | true | true | 0 | 3 |
| 4 | T2 | baseline | 2.1.358 | claude-opus-5-6 | true | true | 1 | 3 |
| 5 | T3 | baseline | 2.1.358 | claude-opus-5-6 | true | true | 1 | 3 |
| 6 | T3 | candidate | 2.1.358 | claude-opus-5-6 | true | true | 0 | 3 |

```
stub series: six slots ran once each; a second run launched nothing
```

## Ledger

The real series, as `trial.ts summary` prints it. No slot is reserved.

| slot | task | arm | state | version | model | complete | correct | refused | modelRequests | subagentRequests | apiRetries | turns | calls | sandboxSuspects | inputTokens | outputTokens | cacheReadTokens | cacheWriteTokens | elapsedMs | stop |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | T1 | baseline | not launched | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable |
| 2 | T1 | candidate | not launched | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable |
| 3 | T2 | candidate | not launched | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable |
| 4 | T2 | baseline | not launched | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable |
| 5 | T3 | baseline | not launched | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable |
| 6 | T3 | candidate | not launched | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable |

## Documentation evidence

The pages were read on 2027-01-01. They describe current Claude Code, not 2.1.358 in particular. Each quote is from the page's Markdown with link targets removed, and `trial.ts quotes` checks it:

```
quotes: 27 checked on 9 pages
```

All 27 were found. Text outside a quote that starts "Inference" was not shown by a page or a command.

### Sandbox scope

> Bash sandboxing isn't a security boundary. Anyone who can choose the commands Claude runs, for example through a malicious repository, can get around it.

Source: <https://code.claude.com/docs/en/sandboxing>

> Claude Code runs these tools itself, so the sandbox doesn't limit them.

Source: <https://code.claude.com/docs/en/sandboxing>

> commands can read most of your files, including many credentials.

Source: <https://code.claude.com/docs/en/sandboxing>

> | Environment variables | Claude Code's environment, including secrets such as `GITHUB_TOKEN` if you exported them |

Source: <https://code.claude.com/docs/en/sandbox-reference>

> Command hooks and local MCP servers run outside the sandbox, with the same access you have.

Source: <https://code.claude.com/docs/en/sandboxing>

> A sandboxed command can write to parts of your repository's `.git` folder.

Source: <https://code.claude.com/docs/en/sandbox-reference>

> You can require Bash sandboxing on your organization's computers through managed settings.

Source: <https://code.claude.com/docs/en/sandbox-admin-config>

The same page warns that some tools and commands stay unsandboxed under such a policy.

**Work repositories.** What this supports: the sandbox is an operating-system limit on where Bash commands and their child processes write and connect, and an organization can require it. What it does not support: treating it as containment for a repository that is not trusted, or as a limit on reads of secrets. By default a command reads most files and inherits Claude Code's environment; a few credential locations are hidden from v2.1.341. Read, Edit, Write, hooks and local MCP servers are outside it. So a work repository would still need its own read denials and environment handling, and for a boundary the container or virtual machine that the page names. Inference: this spike's `denyRead` of one scratch folder says nothing about the files on a real machine.

### Sandbox settings

> `true`: Claude Code exits with an error at startup when `sandbox.enabled` is `true` but the sandbox can't start.

Source: <https://code.claude.com/docs/en/settings-reference#sandbox-failifunavailable>

> **Default**: `false`. Before v2.1.324, the default was `true`

Source: <https://code.claude.com/docs/en/settings-reference#sandbox-autoallowbashifsandboxed>

> `false`: Claude Code ignores the `dangerouslyDisableSandbox` parameter when the value in effect comes from user settings, `--settings`, or managed settings.

Source: <https://code.claude.com/docs/en/settings-reference#sandbox-allowunsandboxedcommands>

> Claude Code adds permission rules in your settings to the same lists: `Edit` allow and deny rules to `allowWrite` and `denyWrite`, `Read` deny rules to `denyRead`, and `WebFetch(domain:...)` allow and deny rules to the `network` domain lists.

Source: <https://code.claude.com/docs/en/settings-reference#sandbox-filesystem>

### Permission modes, and auto-allow under `dontAsk`

> If you set `dontAsk` mode, Claude Code auto-denies every tool call that would otherwise prompt you

Source: <https://code.claude.com/docs/en/permission-modes>

> | `dontAsk` | Blocked | Denied |

Source: <https://code.claude.com/docs/en/sandbox-reference>

That row is "host you haven't allowed" and "unsandboxed command needing approval".

> When you enable sandboxing and set `sandbox.autoAllowBashIfSandboxed` to `true`, sandboxed Bash commands run without prompting.

Source: <https://code.claude.com/docs/en/permissions>

Listed among what auto-allow can still ask about or block:

> Commands that match a Bash deny rule, or an ask rule such as `Bash(git push *)`

Source: <https://code.claude.com/docs/en/sandbox-reference>

**Consequence for role rules.** Deny rules still apply under auto-allow. Inference: for a sandboxed command the role's `allow` list stops being the limit, so the candidate reviewer could run commands that no rule lists, within the sandbox's limits. The direct checks agree for the searches they ran. Two things in the present launch would then be wrong or weaker: `instructions.md` says unlisted commands are refused, and "a reviewer runs no check" rests partly on `churn check` not being allowed (`claude-code.ts`, `permissions`). Whether the CLI would refuse it anyway was not tested.

### Native Read and named-command exceptions

> To block Claude's file tools from reading a file or directory, add a `Read` deny rule for its path

Source: <https://code.claude.com/docs/en/permissions#read-and-edit>

> To make Claude's file tools refuse paths outside the working directories in every permission mode, including `bypassPermissions`, set one or both of these keys to `true`:

Source: <https://code.claude.com/docs/en/permissions#block-file-tool-reads-and-writes-outside-the-working-directories>

The read key is `permissions.blockReadsOutsideWorkingDirectories`. It was not tried. The starter reviewer's bare `Read` allow let the outside marker be read in both arms.

> On macOS, Linux, and WSL, Claude Code leaves Glob and Grep out of the default tool set, and Claude searches with `find` and `grep` through the Bash tool instead.

Source: <https://code.claude.com/docs/en/tools-reference>

The page lists exceptions, and says an allow rule in a settings file is not one. Inference: a macOS reviewer launched as above has no `Grep` or `Glob` tool despite allowing both, so its searches go through Bash. The tool list of the launch was not inspected.

> A built-in set of read-only Bash commands can run without a prompt on paths in your working directories.

Source: <https://code.claude.com/docs/en/permissions#read-only-commands>

> Every subcommand must be allowed for a compound command to run without a prompt

Source: <https://code.claude.com/docs/en/permissions#compound-commands>

> A `cd` into a path inside your working directory or an additional directory is also read-only, and a compound command like `cd packages/api && ls` runs without a prompt when each part qualifies on its own.

Source: <https://code.claude.com/docs/en/permissions#read-only-commands>

Inference: the first two fit the baseline's refusals of searches in the run folder, which is outside the working directory. The third does not fit the baseline's refusals of `cd src && grep …` and `cd src; ls` on 2.1.358. The cause was not established.

> Your entries take a Bash call out of the sandbox only when they cover every command in it, and some call shapes stay sandboxed even then.

Source: <https://code.claude.com/docs/en/settings-reference#sandbox-excludedcommands>

> A `cd`, `pushd`, or `popd`, wherever it appears in the call

Source: <https://code.claude.com/docs/en/settings-reference#sandbox-excludedcommands>

> An excluded command runs with no sandbox limits and goes through your permission rules and permission mode, so it can skip the prompt.

Source: <https://code.claude.com/docs/en/sandbox-setup>

### Hooks

> Most calls that your `permissions.allow` rules or a PreToolUse hook approve run too.

Source: <https://code.claude.com/docs/en/permission-modes#allow-only-pre-approved-tools-with-dontask-mode>

> PreToolUse hook decisions don't bypass permission rules.

Source: <https://code.claude.com/docs/en/permissions#precedence-among-rules-hooks-and-mods>

> On most events, when a hook fails or times out, Claude Code still carries out the action.

Source: <https://code.claude.com/docs/en/hooks>

So a hook can allow a call under `dontAsk`, and deny rules still apply. "Carries out the action" means the call goes on to the normal permission flow unless the hook sets `onFailure: "block"` (v2.1.295 or later). No hook was run in this spike.

## `churn check` and `npm ci`

From the documentation and the code only. Neither was run in a sandbox, and no exception was granted or tried.

**Who has them today.** The starter and project reviewer have neither: the adapter adds no `churn check` rule to a review role, and neither reviewer lists `npm ci`. The implementer, tester-fixer and other write roles list `npm ci` and get `churn check` from the adapter. Under today's rules the two commands are therefore a question for write roles.

**`churn check`.**

- Documented: `Edit` deny rules become sandbox write denials, and `Read` deny rules become read denials.
- Launch rules: the adapter denies `Edit(<state>/**)` and reading `<state>/projects/*/churn.sqlite*`.
- Code: `check.ts` opens that database for writing, takes `check.lock` in the run folder and writes logs there. All are under the state directory.
- Inference: a sandboxed `churn check` would fail to read or write its records. Its child processes, including tests that listen on a port, would also be under the sandbox's network limits (`allowLocalBinding` is `false` by default).

**`npm ci`.**

- Documented: writes are limited to the working directory, temporary folders and a few others; `~/.npm/_logs` is listed, the rest of `~/.npm` is not. A host that is not allowed is blocked under `dontAsk`, and the allowed list starts empty.
- Inference: `npm ci` would need the package registry allowed and write access to its cache. In this spike's candidate the worktree is also write-denied, so it could not write `node_modules`.

**Exceptions.** `excludedCommands` is the documented way to run a named command outside the sandbox. By the quotes above, it does not take a call out unless every command in it is covered, a call with `cd` stays sandboxed, and an excluded command has no sandbox limit. Inference: an exception for `churn check` or `npm ci` would run code from the worktree, such as tests or install scripts, with no sandbox. Not verified.

## Three options

No winner and no recommendation. Only the first has a measurement of the launch itself.

| | A. Claude Code's Bash sandbox with auto-allow | B. `judge()` for Claude through a `PreToolUse` hook | C. Wider `Bash(…)` text rules |
| --- | --- | --- | --- |
| Refusals removed, of the 8 in the baseline | 8, measured | 4 (`run-grep`, `run-rg`, `run-find`, `run-pipe`), from the offline column; no hook was run. The other 4 use `xargs` or `cd` | Not measured. It depends on the rules written |
| What enforces the limit | The operating system, on Bash and its children | Churn's code, reading the command text before it runs | Claude Code's matching of command text |
| Reach of the limit | Write, network and listed read denials; most other reads stay open | `judge()` refuses protected paths, not every outside path | What the rules name; the built-in read-only set stays as it is |
| Native Read | Not covered | `judge()` judges shell commands only; Read would need its own hook rule or deny rules | `Read` rules already govern it; bare `Read` allows the outside marker today |
| Upkeep | Settings per role, path and host lists, named-command exceptions, Linux packages | A parser and its tests in Churn, shared with or split from the Codex hook | Rule lists per role and command spelling |
| Failure mode | Without `failIfUnavailable` it runs unsandboxed; with it, startup fails. A blocked command fails with an OS or network error | A failed or timed-out hook renders no decision unless `onFailure: "block"` | An unmatched command is refused; a rule that is too wide allows more than intended |

For B: a hook that only allows leaves the existing allows and denies in place. One that also denies would refuse `pipe-count`, which the baseline ran. A read-only `judge()` also takes only the listed Git commands.

## Write-capable roles

Only what differs from the reviewer. None of this was measured.

- The worktree must be writable, so the candidate's `denyWrite` of it does not carry over. Auto-allow then lets unlisted commands change files there without a prompt.
- `churn rm` is their delete command. Inference: other shell deletes in writable folders would no longer be stopped by the allow list.
- They have `churn check` and `npm ci`, with the problems above.
- The shared `.git` folder: the page above says sandboxed writes can reach parts of it. The candidate denies the main repository's `.git`; whether a write role works with that was not tried. The factory, not the worker, commits.

## Launch differences from a real worker

- Print mode (`-p`, stream output) instead of an interactive `hc` terminal.
- A 30-turn and 600,000 ms limit instead of the role's own limits.
- No saved session, no resume, auto-update off and the two model-fallback variables set.
- Synthetic project and briefs, the starter reviewer rather than this repository's, no account settings, MCP servers or one-file diff rules.
- Direct checks: a scripted model, dummy credentials, scratch `HOME` and config, and a worktree under the temporary directory.

## Limits

Indirect reads and writes outside the worktree, containment, other platforms and versions, and write roles are **not established**. Adopting any option needs its own request, and probably an ADR, since it changes what ADR 0019 says holds a role's limits ("guard rails, not a sandbox").

## Not verified

- Indirect reads and writes, and so containment. The direct controls are one plain read, two redirects and one `curl`. No indirect path, bypass or hook fault was tried.
- Why each baseline command was refused. The output says only that `dontAsk` denied it.
- What a model does when told, as `instructions.md` does in both arms, that unlisted commands are refused. It may search less in the candidate than the sandbox allows.
- A real worktree location. The scratch project is under the system temporary directory.
- That Claude Code sends nothing outside loopback by a route that ignores the proxy variables. It had no real credential in its environment or its scratch folders; whether it could reach the macOS keychain was not tested beyond the stub seeing only the dummy token.
- Whether the stub runs wrote anything outside scratch, such as Claude Code's own temporary folders.
- Linux and other Claude Code versions.
- `churn check` and `npm ci` inside a sandbox, every exception, options B and C, and write roles.
- Whether the quoted documentation holds for 2.1.358, beyond what the direct checks show.
- That no server-managed setting applies: only the local cache was looked for.
- The offline profile denies sockets, not requests made for a process by another program over macOS IPC.
- Whether `claude auth status` wrote to `~/.claude.json` or other Claude Code state.
- The preflight's refusal paths for managed settings, user settings and environment variables were not exercised.
- `--max-turns 30` is in the CLI reference but not in `claude --help`. The stub sessions accepted it; none came near the limit.
- The live runner against a real provider: its events, above all `rate_limit_event` and `api_retry`, were only made up from the Agent SDK documentation and `usage-allowance/measure.sh`.
- A subagent in a stream: none ran.
- A cleared temporary directory loses the reservations of a series whose rows were never pasted here.
