# Backlog

Churn runs software work for its owner through coding agents, and the owner decides from an app, not from a terminal. The next goal is readiness for work repositories: a low cost for each task, a release cycle, and a factory that a new repository takes up without help. An entry stays here only if it serves that. Remove an entry when it is done.

The backlog has two parts. **Product** is what every repository with a Churn factory gets: the runtime in `packages/` and the starter factory in `packages/cli/assets/starter-factory/`. **This repository** is work on Churn's own checkout, its tests and its `.factory/`, which no other repository receives.

Three decisions of the owner on 2027-01-01 hold until the backlog clears. The integration tests are parked since `4c9e058`: none is run, written or repaired, and `docs/architecture/integration-tests-parked.md` says how to restore them. No `churn update` runs, so a landing does not reach this repository's own floor, and a change to `.factory/` must stay readable by the installed release. Every floor starts fresh at the first update, so no entry needs to move or keep existing state.

Each part is in the order of its estimates, shortest first. An estimate is floor time in the factory until the change lands, and is the driver's guess from the orders that landed on 2026-12-31 and 2027-01-01: 10 to 78 minutes for one order. "Decision" marks an entry that waits for the owner's answer first. Each entry says why it is here and why it has its estimate.

The same entries are in `docs/roadmap/roadmap.json`, which `churn dashboard` shows on the roadmap page. Change both together.

## Product

### One to two hours each

1. **The next attempt is told that the earlier work is in the worktree.** Estimate: about 1 h. Decision: whether a try that added work counts against the limit. A step that does not end `done` is not committed, but its work stays in the order's worktree and the next attempt starts from it. The brief says so only after an allowance ending or a switch of harness, and each try counts against the limit of three.
   - Why: On 2027-01-01 four orders blocked this way: the first conversion order (nine implementer attempts, cancelled), the driver's MCP server twice (six attempts) and the Git reads order once (three). In each, the plan's step was larger than one attempt, and each block cost an owner's reply.
   - Why this estimate: A section of the brief in `start.ts` and, if the owner wants it, the count in `claimTask`. Checked against the code on 2027-01-01: the work is not lost.
2. **A repeat review keeps to its findings.** Estimate: about 1 h. Decision: what a repeat review may still require. A review that reads a fix may raise new findings in parts that it read before. The third `changes_requested` then blocks the order, though every earlier finding was fixed.
   - Why: On 2027-01-01 five orders blocked at the third round, one of them twice. Each round fixed what the round before had found and met new, rarer cases: a nested bare repository, a directory named like a subcommand, a rounding difference of $0.0001. The driver's direction that closed them: a repeat review requires only what fails a case that the order names or breaks behavior that existed before; anything else is a note for a later order. Later the same day the Git reads order took 10 review runs and 15 implementer runs for 362 lines (42.6 minutes), and the MCP server order reached finding F16 over six reviews, the last ones about files that SQLite creates by itself.
   - Why this estimate: Text of the reviewer's brief for a repeat review, and the rule for what counts toward the block. The owner decides the rule.
3. **An order goes on after a task fails for good or is replaced.** Estimate: 1 to 2 h. Decision: it changes ADR 0063. After a task's third failure the task cannot start again, and the owner's reply does not reset its attempts. When the owner's reply makes the foreman plan the rest again, the tasks of the old plan stay: a failed one refuses the review until the owner runs `churn retire-task`, and a waiting one cannot be retired at all, so it must be run as an empty check.
   - Why: On the commit-subjects order the owner changed the database by hand to go on. On 2027-01-01 the driver retired superseded tasks on two orders, three times, and one order had to run two replaced tasks to reach its review. No owner of a work repository can be asked to do that. On the release order of 2027-01-01 the one tester-fixer task of a one-order feature used its three attempts: it could not start again, a second one was refused, and `churn retire-task` refused because no later task had passed. The way out was an implementer task on the owner's word, then the retirement.
   - Why this estimate: The foreman replaces tasks when it plans again, or a retirement that takes a waiting task, and a new ADR. Checked against the code on 2027-01-01.
4. **The foreman starts each wake with a fresh session.** Estimate: about 1 h. Each wake sends the foreman the order's whole record, and its pi session keeps every one of them (`--session-id` is the order's slug). On a long order the session outgrows the model's context, pi's own recovery fails, and every later wake ends with "the model stopped with reason length".
   - Why: On 2027-01-01 the MCP server order's foreman failed three times after 39 wakes, with a session of 2.9 MB and about 581,000 tokens. The driver moved the session file aside by hand to go on. The prompt says itself that the tables are the truth and not the model's memory, so a saved session adds cost on every wake and no knowledge.
   - Why this estimate: The arguments of the foreman's pi run in `packages/cli/src/pi.ts` and a unit test. The curator and the lead use their own sessions and are not part of it.

### Two to six hours each

5. **A Codex driver.** Estimate: 3 to 4 h. Decision: a live Codex trial needs the owner's word. `churn driver` starts only a Claude Code session. Its cost is in `churn report` since `97814eb`, as a line of its own. To find out: how a Codex driver learns that the factory needs it, and whether a filter on command output, such as rtk, lowers a driver's cost.
   - Why: The owner asked for it on 2026-12-31. On a work installation every token of the driver is billed, and the owner has a Codex subscription that a Claude Code driver does not use.
   - Why this estimate: A Codex driver needs a way to be woken and a live trial.
6. **The curator drafts a wide mechanical change.** Estimate: 2 to 3 h. It names every file, at most ten for a slice. A change that one command makes and the checks prove needs a route that names a pattern and a proof.
   - Why: The rename to Churn on 2026-12-27 touched 98 files and could not be drafted, so the owner made it outside the factory. Work repositories have renames and migrations of this kind.
   - Why this estimate: A new route in the curator and an ADR.
7. **The driver acts under a recorded delegation.** Estimate: 2 to 4 h. Decision: which stops it covers. The owner console already has grants with a scope and a bound on spending (ADRs 0078 to 0080), and `churn driver-floor` shows them as `delegation.grants`. The driver session uses none of it: the owner hands it delegation in words, and the floor does not know. To find out: whether the driver takes the same grants; which stops a grant covers and which stay the owner's alone (`churn home approve`, `churn update`, a push, spending API credit); and how the record shows that the driver acted.
   - Why: The owner asked for it on 2026-12-31 and delegated in words three times since. The record cannot tell the driver's Hand in, reply or merge from the owner's.
   - Why this estimate: The grants, their records and their checks exist for the console. The work is to let the driver's commands run under one, which is less than the 3 to 4 h first guessed.
8. **Work leaves as a push or a pull request.** Estimate: 3 to 5 h. Decision: the remote, and a review of the history first. One command pushes, and the roster shows how many commits the target is ahead of the remote and which work orders they are. A work repository needs the pull request route. Before the first push of this repository, the owner reviews its history for text that must not be published.
   - Why: A work repository lands changes through pull requests, so without this route Churn cannot be used there. This repository is 92 commits ahead of its remote.
   - Why this estimate: About 2 h for the push command and the roster's field, and 2 to 3 h for the pull request route.
9. **An MCP server for the driver.** Estimate: 3 to 5 h. The driver talks to Churn through a server with a few typed tools, in place of shell commands and a skill that explains their JSON. One call answers a whole question, such as why an order is blocked and what the owner can do about it, so the driver does not take several turns of roster, request list and logs to get there. A tool returns a digest, and the full record only when asked.
   - Why: The owner asked for it on 2027-01-01, in place of the owner's client for now. On that day each event of the factory cost the driver two to four commands and a filter written by hand. Uber found that a tool which runs the whole loop and returns a summary saves 55 % to 100 % of the tokens, and that tool schemas are paid for on every turn, so the tools must be few. Any later client can use the same server.
   - Why this estimate: Churn already serves two MCP tools to Codex workers, and `churn driver-floor` is the digest of one project. A server with about six tools over commands that exist. The owner decided on 2027-01-01: it reads and relays, with the actions that the skill allows today, and never `churn home approve`, `churn update` or a push.
10. **A benchmark for each role, from a repository's own landed orders.** Estimate: 4 to 6 h, after a spike. A landed order holds its request, plan, diff and review findings. A replay gives the cost, the quality and the reliability of a model on a harness for that role, and the role moves to the best of them.
   - Why: Each role's model is chosen by judgement. The lean reviewer spike changed the model and the harness together, so its saving belonged to neither. On 2027-01-01 the implementer stopped nine times and nothing says whether the model or the brief was the cause. Uber builds such a benchmark for every agent and checks it again when models change.
   - Why this estimate: A spike first, on the replay script of `spikes/lean-reviewer`, then a command. Each run spends model tokens.
11. **Onboarding that the driver leads.** Estimate: 4 to 6 h. To find out: what the driver can do faster by reading the repository itself; which questions it must ask the owner first (the checks, the protected paths, the lanes, the conventions); and what it shows while the work runs.
   - Why: The owner found onboarding slow and opaque on two repositories (2026-12-31). `churn onboard` prints a summary and one order ID, and nothing more while the factory is adapted. It is the first thing that the owner of a work repository sees.
   - Why this estimate: Changes to the driver's skill and to what `churn onboard` prints, after the questions are designed.
12. **Other sources of work.** Estimate: 3 to 5 h for each source. A backlog file in the repository, then GitHub issues and Jira.
   - Why: The owner's goal is to automate day-job work, and that work arrives as issues and tickets. A request is typed by hand today.
   - Why this estimate: One reader for each source, which enters as external text and waits for Hand in.
13. **One `.churn` folder for an installation.** Estimate: 4 to 8 h. One place for the user config, the state, the runtime releases and every project's definition. This is for the personal installation; work gets its own product name. To find out: whether a project may keep `.factory/` in its repository; how a change to a central definition is approved and checked; and how order ids stay apart across projects.
   - Why: The owner asked for it on 2026-12-31. These are in three places now: the config folder, the state directory, and `.factory/` in each repository.
   - Why this estimate: Every floor starts fresh at the first update, so no existing state or config has to move. That removes the migration, which was most of the earlier estimate of 1 to 2 days.

### More than a day

14. **One typed schema for the database, with generated migrations.** Estimate: eight work orders, 2,000 to 3,500 changed lines. Decision: adopt now on a release candidate, or wait. The spike landed on 2027-01-01 (`spikes/db-schema/REPORT.md`, `fd6f9b9`). Drizzle 1.0.0-rc.6 gives one schema file, generated SQL and typed queries on Churn's own `node:sqlite` handle with no build step, but the stable `drizzle-orm` 0.45.4 has no `node:sqlite` driver. Prisma is excluded: its transactions are async and it owns the connection. Drizzle Kit would only write the SQL; `openDb`, the `migrations` array and `transaction()` stay.
   - Why: The owner asked for it on 2027-01-01. `packages/cli/src/db/migrations.ts` is 71 statements appended by hand, and the 26 modules of `packages/cli/src/db/` hold 458 `prepare` and `exec` calls that cast each row field by field.
   - Why this estimate: The spike's own count: one order for the schema file, the dependency and its ADR, then seven independent orders by module group. Its size estimate has low confidence, from two sampled modules.
   - The driver's recommendation: wait for Drizzle 1.0. A release candidate would be a dependency of every release, and the move rewrites every database module while the integration tests are parked. If the owner waits, nothing in the repository changes.
15. **An owner's client outside the terminal.** Estimate: weeks, and a design first. A client of Churn's own, not tied to herdr-app, on a core API with thin adapters. The owner moved it to evaluation on 2027-01-01: the MCP server for the driver comes first, and the local dashboard, `churn console` and the driver session do this work until then.
   - Why: The owner's goal is to run day-job and freelance work from an app, not from terminals (2026-12-30). What the client needs from Churn is clearer once the driver's MCP server exists, because both use the same calls.
   - Why this estimate: Nothing can be estimated before a design.

### No estimate

16. **A worker is held to the files its order names.** Estimate: none. The review is what catches a stray edit.
   - Why: On the fastify trial a worker changed a file outside its order's scope and the change merged. `docs/ONBOARDING.md` names this limit.
   - Why this estimate: No design is chosen.
17. **The factory says which declared settings it does not act on.** Estimate: none. A `.factory/` may declare settings that this runtime does not act on. `churn validate-definition` prints the loader's warnings, and `churn onboard` prints them when it registers a home. Every other load drops them.
   - Why: From the Open Factory Spec spike of 2026-12-26. `docs/ONBOARDING.md` names this limit.
   - Why this estimate: No design is chosen for where else a warning belongs.
18. **Whether the ai-memory tool stays.** Estimate: none. Decision: whether it stays. No worker has asked the memory anything (ADR 0029), and Churn's own factory uses none.
   - Why: A part that no worker uses is one more thing to install, secure and explain on a work machine.
   - Why this estimate: It is a decision, not work.

## This repository

### Under one hour each

1. **Delete `docs/plan/PLAN.md`.** Estimate: minutes. Decision: the owner's word. It is the v0.1 design, which ADR 0025 replaced, and `AGENTS.md` points agents to it.
   - Why: It is 1,358 lines that an agent may read as current. Its own first line says it is history.
   - Why this estimate: One deleted file and one line of `AGENTS.md`, by hand.

### More than a day

2. **Clean up the integration layer after the backlog clears.** Estimate: 1 to 2 days, after the backlog clears. A few full runs, then repairs: the contract tests of the `wt` and `hc` stand-ins first, then what has gone stale. The ledgers `merge-integration-coverage.md`, `lanes-integration-coverage.md` and `features-integration-coverage.md` in `docs/architecture/` list the rules that only an integration case proves. `docs/architecture/integration-tests-parked.md` lists the repairs that landings have owed since the parking; the first is four fixtures that call a plain `churn update`, which refuses without a version tag since `d7fcaf4`. The first `churn update` runs the candidate's integration check, so these come before it.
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
