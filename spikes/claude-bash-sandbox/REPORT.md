# Claude Code reviewer search friction: Bash sandbox spike

## Status

Launch rendering, preflight, the local direct checks and the six-slot live runner are done. **No live session has run, and the preflight says `mayRun: false`**, so none may run under the rules of this order. Incremental spend: $0; no API credit, overage, fallback or Codex session. The direct checks ran real Claude Code against a scripted model on this machine with dummy credentials. The model requests went to that local stub, and nothing was spent.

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

## Not verified

- Indirect reads and writes, and so containment. The direct controls are one plain read, two redirects and one `curl`. No indirect path, bypass or hook fault was tried.
- Why each baseline command was refused. The output says only that `dontAsk` denied it.
- What a model does when told, as `instructions.md` does in both arms, that unlisted commands are refused. It may search less in the candidate than the sandbox allows.
- A real worktree location. The scratch project is under the system temporary directory.
- That Claude Code sends nothing outside loopback by a route that ignores the proxy variables. It had no real credential in its environment or its scratch folders; whether it could reach the macOS keychain was not tested beyond the stub seeing only the dummy token.
- Whether the stub runs wrote anything outside scratch, such as Claude Code's own temporary folders.
- Linux and other Claude Code versions.
- That no server-managed setting applies: only the local cache was looked for.
- The offline profile denies sockets, not requests made for a process by another program over macOS IPC.
- Whether `claude auth status` wrote to `~/.claude.json` or other Claude Code state.
- The preflight's refusal paths for managed settings, user settings and environment variables were not exercised.
- `--max-turns 30` is in the CLI reference but not in `claude --help`. The stub sessions accepted it; none came near the limit.
- The live runner against a real provider: its events, above all `rate_limit_event` and `api_retry`, were only made up from the Agent SDK documentation and `usage-allowance/measure.sh`.
- A subagent in a stream: none ran.
- A cleared temporary directory loses the reservations of a series whose rows were never pasted here.
