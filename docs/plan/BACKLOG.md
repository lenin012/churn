# Backlog

Churn runs software work for its owner through coding agents, and the owner decides from an app, not from a terminal. The next goal is readiness for work repositories: a low cost for each task, a release cycle, and a factory that a new repository takes up without help. An entry stays here only if it serves that. Remove an entry when it is done.

The backlog has two parts. **Product** is what every repository with a Churn factory gets: the runtime in `packages/` and the starter factory in `packages/cli/assets/starter-factory/`. **This repository** is work on Churn's own checkout, its tests and its `.factory/`, which no other repository receives.

Three decisions of the owner on 2027-01-01 hold until the backlog clears. The integration tests are parked since `4c9e058`: none is run, written or repaired, and `docs/architecture/integration-tests-parked.md` says how to restore them. No `churn update` runs, so a landing does not reach this repository's own floor, and a change to `.factory/` must stay readable by the installed release. Every floor starts fresh at the first update, so no entry needs to move or keep existing state.

Each part is in the order of its estimates, shortest first. An estimate is floor time in the factory until the change lands, and is the driver's guess from the orders that landed on 2026-12-31 and 2027-01-01: 10 to 78 minutes for one order. "Decision" marks an entry that waits for the owner's answer first. Each entry says why it is here and why it has its estimate.

The same entries are in `docs/roadmap/roadmap.json`, which `churn dashboard` shows on the roadmap page. Change both together.

## Product

### Under one hour each

1. **The driver's skill reads the short floor, not the whole roster.** Estimate: about 0.5 h. The skill tells the driver to read `churn roster --json`, which is 14 MB on this machine. `churn roster --json --short` is 198 KB, and `churn driver-floor --repo <repo> --json` is under 1 KB for one project. The skill names neither.
   - Why: The driver reads the roster after every event of the factory. A driver that does not filter it pays for all 14 MB on each read, and the driver's cost is the one cost that no report shows. Uber measured 55 % to 100 % fewer tokens when a tool returns a summary in place of its raw output. The MCP server for the driver replaces this entry when it lands.
   - Why this estimate: A change to `skills/churn-driver/SKILL.md` and its wait helper, with no new command. The repair order of 2027-01-01 changed one test file and landed in 10 minutes.
2. **The hc driver reports a failed start of `hc`.** Estimate: about 0.5 h. `connect()` in `packages/hc/src/index.ts` ignores the child's `error` and waits for its stdout to end. With no `hc` program, `hc.events().next()` never settles.
   - Why: A machine without `hc` hangs with no message. It is the first fault that a new installation can meet, and onboarding is where the owner found Churn opaque.
   - Why this estimate: One function in `packages/hc` and one unit test on the hc stand-in, which landed on 2027-01-01.
3. **A repeated `churn_check` after an edit gives a new verdict.** Estimate: about 0.5 h. A Codex worker that repeats the check after it edits can get the earlier verdict.
   - Why: A stale pass hands off a change that fails at the merge, and the failure then costs a tester-fixer run. Seen with a Codex worker.
   - Why this estimate: One condition where a stored verdict is reused, and a test. The size of the repair order.
4. **Progress from a long check for a Codex worker.** Estimate: about 1 h. A Codex worker gets nothing from `churn_check` until the check ends.
   - Why: On the commit-subjects order the tester-fixer ran four times for 33.9 minutes, and three of the runs were wasted while long checks gave no sign of life. The owner released the held request on 2027-01-01. It goes after the order for a repeated check, because both change `codex-worker-actions.ts`.
   - Why this estimate: The request is written. The change is in the same tool as the check-in for a long command, which landed as one order.
5. **A reading of the Codex allowance stays fresh for one hour.** Estimate: about 0.5 h. A reading is fresh for five minutes after a Codex session ends. After a longer pause the next start is on `slow`, however little of the allowance is used. The owner decided on 2027-01-01: fresh for 60 minutes, and the rest of ADR 0121 stays.
   - Why: On 2027-01-01 two planners waited behind a third while 3 % of the weekly allowance was used and the limit was 4 workers. It costs wall time, not tokens, and it is worst after a stage that runs on Claude Code.
   - Why this estimate: One constant in `codex-meter.ts`, its tests and a new ADR. On the floor since 2027-01-01.

### One to two hours each

6. **The next attempt is told that the earlier work is in the worktree.** Estimate: about 1 h. Decision: whether a try that added work counts against the limit. A step that does not end `done` is not committed, but its work stays in the order's worktree and the next attempt starts from it. The brief says so only after an allowance ending or a switch of harness, and each try counts against the limit of three.
   - Why: On 2027-01-01 one order blocked three times and used nine implementer attempts, and was cancelled. The causes were a plan that asked for more than the request and a brief that marked a needed file as read-only. Each block also cost an owner's reply. The owner left this out of the run of 2027-01-01.
   - Why this estimate: A section of the brief in `start.ts` and, if the owner wants it, the count in `claimTask`. Checked against the code on 2027-01-01: the work is not lost, which the earlier entry claimed.
7. **A one-order feature goes on after its tester-fixer uses up its attempts.** Estimate: about 1 h. Decision: it changes ADR 0063. After the third failure the tester-fixer's task cannot start again, and the owner's reply does not reset its attempts. The way on that exists is roundabout: a reply that makes the foreman add another task, and `churn retire-task` for the failed one once a later task passed.
   - Why: On the commit-subjects order the tester-fixer failed three times and the owner changed the database by hand to go on. No owner of a work repository can be asked to do that. The owner left this out of the run of 2027-01-01.
   - Why this estimate: One route after the third failure and a new ADR. Checked against the code on 2027-01-01: cancel is not the only exit, which the earlier entry claimed.
8. **A Codex worker reads its own diff and Git refs.** Estimate: about 1 h. It cannot read its full diff, cannot read Git refs or the state to check where a figure comes from, and `git -C <folder>` is refused.
   - Why: A Codex implementer reported on 2026-12-31 that it could not read its own diff for its self-check. On 2027-01-01 an order blocked for an owner's reply because its worker could not confirm a baseline from Git refs. Each role gets the access it needs and no more.
   - Why this estimate: Rules of the Codex hook for read-only Git forms, with tests. The earlier fix of the hook's read gaps was one commit.
9. **`churn report` explains a change in cost.** Estimate: 1 to 1.5 h. The price per landing of two periods is split into runs per step, tokens per run and price per token, with nothing left unexplained.
   - Why: Cost per task is the owner's first measure for work repositories. The report gives totals by harness and cannot say why a landing cost more this week than last. Uber splits every change in cost this way and allows no unexplained remainder.
   - Why this estimate: A change to the report only, on records that exist. The per-harness figures of the report landed as one order.
10. **A proof names the tree that its check left.** Estimate: about 1 h. A check that edits tracked files changes the tree for the checks after it, while their proofs name the commit.
   - Why: A work repository with a formatter or a code generator among its checks meets this on its first landing, and the proof is then wrong in silence. It has not happened in this repository.
   - Why this estimate: One test of the tree after each check, and a refusal or a record. One function and its tests.
11. **A role declares a model for its sub-agents.** Estimate: 1 to 1.5 h. A role on Claude Code declares `x-churn.subagentModel`, and the launch applies it to that role's session. A sub-agent model is for search and reading only: a small model never plans, reviews or writes code. A role can already declare its reasoning effort (`harness.reasoningLevel`), so that half of the earlier entry is done.
   - Why: A search or a file survey does not need the model that plans or writes code. Uber names the sub-agent default its strongest lever. Codex sub-agents are off, so this is for Claude Code roles.
   - Why this estimate: A field of the definition, its validation, and one launch adapter. On the floor since 2027-01-01.

### Two to six hours each

12. **The report flags waste that only a transcript shows.** Estimate: 2 to 3 h. `churn report` already shows failed attempts, refused calls, cold and resumed runs, and cache writes at the wrong lifetime. It does not show a large tool result that is billed again on every turn, a fixed prefix that is too big, or a cold start where a warm one was possible. Each flag gets its cost and a remedy.
   - Why: On the lanes order of 2027-01-01 all 12 implementer runs on Codex started cold, and handoffs were 37 of its 77 minutes; a person found both by reading `churn timing`. Uber's analyzer names 16 patterns, each with its cost. The owner wants measurement before any limit on spend.
   - Why this estimate: It reads the transcripts of two harnesses and adds a part to the report. It waits until the three report orders of 2027-01-01 have landed, because it changes the same files.
13. **Feedback from the agents.** Estimate: 2 to 3 h. An agent says what blocked it, what it worked around and what it wished it had. The note is a short, optional part of each final report, stored with the attempt and shown as one ledger in `churn report`, beside the counted signals for the same attempts. It advises and changes nothing by itself. Its text is data, never instructions.
   - Why: The owner asked for it on 2026-12-31. A Codex implementer's note that it could not read its own diff was found only by chance. To find out: the kinds of wish, and how a wish is matched to a measured fault, because a model tends to ask for more access.
   - Why this estimate: A part of the brief for two harnesses, a database migration and a ledger in the report. The report by harness, with its migration, landed as one order.
14. **The driver's cost in the report, then a Codex driver.** Estimate: 2 h, then 3 to 4 h. Decision: the second part, a live Codex trial, needs the owner's word. `churn driver` starts only a Claude Code session, and no driver session's tokens are recorded. `churn report` also has runs with no price, which the baseline must not hide.
   - Why: The owner asked for it on 2026-12-31. The driver's session is the longest of a project and is the only one whose cost is invisible; on a work installation every token is billed. To find out: how a Codex driver learns that the factory needs it; whether the driver's cost is its own line or part of the price per landing; and whether a filter on command output, such as rtk, lowers it.
   - Why this estimate: Recording a Claude Code driver reuses the transcript reader, about 2 h. A Codex driver needs a way to be woken and a live trial, 3 to 4 h more.
15. **The starter factory offers layered checks and more lanes.** Estimate: 2 to 4 h. Decision: what a new factory gets by default. `churn onboard` writes the lanes `build` and `line-assembly` and four plain checks. Layered checks and the lanes `architecture`, `integration` and `rules-testing` exist only in this repository's `.factory/`.
   - Why: Found on 2027-01-01: a repository onboarded today gets none of the setup that shortens this repository's own cycle. Work on this repository reaches others only through the runtime or the starter factory.
   - Why this estimate: Files of the starter factory and the tests of `churn onboard`. The range is wide because a repository needs its tests sorted by layer before layered checks can be on.
16. **The curator drafts a wide mechanical change.** Estimate: 2 to 3 h. It names every file, at most ten for a slice. A change that one command makes and the checks prove needs a route that names a pattern and a proof.
   - Why: The rename to Churn on 2026-12-27 touched 98 files and could not be drafted, so the owner made it outside the factory. Work repositories have renames and migrations of this kind.
   - Why this estimate: A new route in the curator and an ADR.
17. **The driver acts under a recorded delegation.** Estimate: 2 to 4 h. Decision: which stops it covers. The owner console already has grants with a scope and a bound on spending (ADRs 0078 to 0080), and `churn driver-floor` shows them as `delegation.grants`. The driver session uses none of it: the owner hands it delegation in words, and the floor does not know. To find out: whether the driver takes the same grants; which stops a grant covers and which stay the owner's alone (`churn home approve`, `churn update`, a push, spending API credit); and how the record shows that the driver acted.
   - Why: The owner asked for it on 2026-12-31 and delegated in words three times since. The record cannot tell the driver's Hand in, reply or merge from the owner's.
   - Why this estimate: The grants, their records and their checks exist for the console. The work is to let the driver's commands run under one, which is less than the 3 to 4 h first guessed.
18. **Work leaves as a push or a pull request.** Estimate: 3 to 5 h. Decision: the remote, and a review of the history first. One command pushes, and the roster shows how many commits the target is ahead of the remote and which work orders they are. A work repository needs the pull request route. Before the first push of this repository, the owner reviews its history for text that must not be published.
   - Why: A work repository lands changes through pull requests, so without this route Churn cannot be used there. This repository is 92 commits ahead of its remote.
   - Why this estimate: About 2 h for the push command and the roster's field, and 2 to 3 h for the pull request route.
19. **An MCP server for the driver.** Estimate: 3 to 5 h. The driver talks to Churn through a server with a few typed tools, in place of shell commands and a skill that explains their JSON. One call answers a whole question, such as why an order is blocked and what the owner can do about it, so the driver does not take several turns of roster, request list and logs to get there. A tool returns a digest, and the full record only when asked.
   - Why: The owner asked for it on 2027-01-01, in place of the owner's client for now. On that day each event of the factory cost the driver two to four commands and a filter written by hand. Uber found that a tool which runs the whole loop and returns a summary saves 55 % to 100 % of the tokens, and that tool schemas are paid for on every turn, so the tools must be few. Any later client can use the same server.
   - Why this estimate: Churn already serves two MCP tools to Codex workers, and `churn driver-floor` is the digest of one project. A server with about six tools over commands that exist. The owner decided on 2027-01-01: it reads and relays, with the actions that the skill allows today, and never `churn home approve`, `churn update` or a push.
20. **A benchmark for each role, from a repository's own landed orders.** Estimate: 4 to 6 h, after a spike. A landed order holds its request, plan, diff and review findings. A replay gives the cost, the quality and the reliability of a model on a harness for that role, and the role moves to the best of them.
   - Why: Each role's model is chosen by judgement. The lean reviewer spike changed the model and the harness together, so its saving belonged to neither. On 2027-01-01 the implementer stopped nine times and nothing says whether the model or the brief was the cause. Uber builds such a benchmark for every agent and checks it again when models change.
   - Why this estimate: A spike first, on the replay script of `spikes/lean-reviewer`, then a command. Each run spends model tokens.
21. **Onboarding that the driver leads.** Estimate: 4 to 6 h. To find out: what the driver can do faster by reading the repository itself; which questions it must ask the owner first (the checks, the protected paths, the lanes, the conventions); and what it shows while the work runs.
   - Why: The owner found onboarding slow and opaque on two repositories (2026-12-31). `churn onboard` prints a summary and one order ID, and nothing more while the factory is adapted. It is the first thing that the owner of a work repository sees.
   - Why this estimate: Changes to the driver's skill and to what `churn onboard` prints, after the questions are designed.
22. **A release cycle.** Estimate: 4 to 8 h. Decision: what a release is. `churn update` selects a runtime release built from a commit of the source checkout (ADR 0082). There are no versions, no notes of what changed and no published artifact. To find out: what a release is, what must pass before one is cut, how an installation learns of one and rolls back, and how a second product name shares the code.
   - Why: The owner wants it before any work repository is onboarded (2026-12-31). No `churn update` runs until the backlog clears, so the first release is cut then, and it is the first one that an installation takes with nothing to say what it changes.
   - Why this estimate: Versions, notes and a way back. The range is wide because the owner's answers set the size.
23. **Other sources of work.** Estimate: 3 to 5 h for each source. A backlog file in the repository, then GitHub issues and Jira.
   - Why: The owner's goal is to automate day-job work, and that work arrives as issues and tickets. A request is typed by hand today.
   - Why this estimate: One reader for each source, which enters as external text and waits for Hand in.
24. **One `.churn` folder for an installation.** Estimate: 4 to 8 h. One place for the user config, the state, the runtime releases and every project's definition. This is for the personal installation; work gets its own product name. To find out: whether a project may keep `.factory/` in its repository; how a change to a central definition is approved and checked; and how order ids stay apart across projects.
   - Why: The owner asked for it on 2026-12-31. These are in three places now: the config folder, the state directory, and `.factory/` in each repository.
   - Why this estimate: Every floor starts fresh at the first update, so no existing state or config has to move. That removes the migration, which was most of the earlier estimate of 1 to 2 days.

### More than a day

25. **One typed schema for the database, with generated migrations.** Estimate: a spike of 2 to 3 h, then 1 to 2 days. The schema is declared once. A migration is generated from a change to it, in the way of Prisma, and the code reads and writes through a typed interface in place of SQL strings and casts. To find out: which tool fits a repository with no build step on `node:sqlite`, since Prisma generates its client in a build step; or whether a schema file with a small generator of our own is enough.
   - Why: The owner asked for it on 2027-01-01. `packages/cli/src/db/migrations.ts` is 69 statements appended by hand, and the 26 modules of `packages/cli/src/db/` are 6,200 lines that cast each row field by field. Every floor starts fresh at the first update, so no old database has to be carried and the schema can be restated once.
   - Why this estimate: The spike picks the tool on two or three modules. The move then touches all 26 modules and every caller's types, in several orders.
26. **An owner's client outside the terminal.** Estimate: weeks, and a design first. A client of Churn's own, not tied to herdr-app, on a core API with thin adapters. The owner moved it to evaluation on 2027-01-01: the MCP server for the driver comes first, and the local dashboard, `churn console` and the driver session do this work until then.
   - Why: The owner's goal is to run day-job and freelance work from an app, not from terminals (2026-12-30). What the client needs from Churn is clearer once the driver's MCP server exists, because both use the same calls.
   - Why this estimate: Nothing can be estimated before a design.

### No estimate

27. **A worker is held to the files its order names.** Estimate: none. The review is what catches a stray edit.
   - Why: On the fastify trial a worker changed a file outside its order's scope and the change merged. `docs/ONBOARDING.md` names this limit.
   - Why this estimate: No design is chosen.
28. **The factory says which declared settings it does not act on.** Estimate: none. A `.factory/` may declare settings that this runtime does not act on. `churn validate-definition` prints the loader's warnings, and `churn onboard` prints them when it registers a home. Every other load drops them.
   - Why: From the Open Factory Spec spike of 2026-12-26. `docs/ONBOARDING.md` names this limit.
   - Why this estimate: No design is chosen for where else a warning belongs.
29. **Whether the ai-memory tool stays.** Estimate: none. Decision: whether it stays. No worker has asked the memory anything (ADR 0029), and Churn's own factory uses none.
   - Why: A part that no worker uses is one more thing to install, secure and explain on a work machine.
   - Why this estimate: It is a decision, not work.

## This repository

### Under one hour each

1. **Delete `docs/plan/PLAN.md`.** Estimate: minutes. Decision: the owner's word. It is the v0.1 design, which ADR 0025 replaced, and `AGENTS.md` points agents to it.
   - Why: It is 1,358 lines that an agent may read as current. Its own first line says it is history.
   - Why this estimate: One deleted file and one line of `AGENTS.md`, by hand.

### More than a day

2. **Clean up the integration layer after the backlog clears.** Estimate: 1 to 2 days, after the backlog clears. A few full runs, then repairs: the contract tests of the `wt` and `hc` stand-ins first, then what has gone stale. The ledgers `merge-integration-coverage.md`, `lanes-integration-coverage.md` and `features-integration-coverage.md` in `docs/architecture/` list the rules that only an integration case proves.
   - Why: The owner's plan for the end of the parking. Until then nothing proves what only a real process shows: crash recovery, signals, two merges at once, and real Git, `wt` and `hc`.
   - Why this estimate: Unknown until the first run. Every failure then has the whole backlog as its possible cause, so the range is wide.
3. **Rules and decisions as typed data, with the documents generated from it.** Estimate: days. Decision: parked by the owner on 2026-12-28. One piece of work: a rules registry and a new decision practice. `docs/rules-catalogue.md` exists. Decided for the registry: one JSON Lines file for each area in `docs/rules-registry/`, with JSON Schema files, the fields `enforcingExport`, `provingTests`, `appliesWhen`, `replacesRuleIds` and `ownerAccepted`, and the ADR index generated inside `docs/adr/README.md`.
   - Why: Churn is built by agents, and they read rules more reliably as checked data than as prose: the catalogue took five reviews because a model typed every entry and line citation by hand.
   - Why this estimate: It rewrites how 125 ADRs and 204 rules are kept.

### No estimate

4. **A model for each of this factory's roles, chosen by the benchmark.** Estimate: after the benchmark. The planner and the reviewer run on `gpt-6.2-sol` and the build roles on `gpt-6.1-terra`, by the owner's choice of 2026-12-31.
   - Why: The choice has no measurement behind it yet.
   - Why this estimate: It is a change of values in `.factory/`, once the benchmark exists.

## Parked by the owner

- **Lean, purpose-built workers on pi or a custom harness** (2026-12-31). Workers stay on Claude Code and Codex. The evidence is in `spikes/lean-reviewer/REPORT.md`.

## Not verified yet

These paths have run only in tests. They are not a test plan: real work reaches each of them in time, and it is handled then. If a work order blocks or behaves oddly, look here first. The evidence is the order's reason in the roster, and `wake.log` and `merge.log` under `<state>/orders/<slug>/`.

- pi with a real model error or a used-up allowance.
- A Codex session that the provider ends at the limit of the allowance (ADR 0121).
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
