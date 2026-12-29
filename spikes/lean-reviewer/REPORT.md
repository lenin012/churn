# Lean build reviewer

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
6. **A second MCP server arrived after the first call.** `context7` added its instructions and two tool schemas, about 3,200 tokens (estimated), in all three reviews, and was never called. A search of `.factory/` and `packages/agents/src` found no mention of it. Where the session got it from, despite `--strict-mcp-config`, was not checked.
7. **The transcript misses one request in two reviews of three.** `cost-state` counts more than the assistant records add up to in R1 and R3: about 540 fresh input tokens, about 25 output tokens and a read of the whole conversation (US$0.023 and 0.039, measured difference at fitted rates). In R3 it is 137,799 of 548,338 cache-read tokens, so totals taken from the transcript, as `direction.ts` takes them, are low. It looks like a next-prompt suggestion, but that was not confirmed.
8. **One refusal, in R3** (a `cat` of an implementer's result file). The call after it added 20,017 tokens, of which the refused result is about 290 (estimated). The rest came from the other results in the same batch.
9. **R2 and R3 grew mainly by reading code.** One test file alone added about 16,300 tokens to each (estimated).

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

