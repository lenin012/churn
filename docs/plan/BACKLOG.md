# Backlog

Churn runs software work for its owner through coding agents, and the owner decides from an app, not from a terminal. The next goal is readiness for work repositories: a low cost for each task, a release cycle, and a factory that a new repository takes up without help. An entry stays here only if it serves that. Remove an entry when it is done.

The backlog has two parts. **Product** is what every repository with a Churn factory gets: the runtime in `packages/` and the starter factory in `packages/cli/assets/starter-factory/`. **This repository** is work on Churn's own checkout, its tests and its `.factory/`, which no other repository receives.

Two decisions of the owner on 2027-01-01 hold until the product is certain. No `churn update` runs, so a landing does not reach this repository's own floor, and a change to `.factory/` must stay readable by the installed release. Every floor starts fresh at the first update, so no entry needs to move or keep existing state. The integration tests were parked from `4c9e058` to `43cdf718` of the same day: workers write, repair and run them again, a merge runs the integration files its landing changes, and the periodic full runs stay postponed (`fullEveryMerges: 100000`) until a whole run passes. `docs/architecture/integration-tests-parked.md` is the restoration guide.

Each part is in the order of its estimates, shortest first. An estimate is floor time in the factory until the change lands, and is the driver's guess from the orders that landed on 2026-12-31 and 2027-01-01: 10 to 78 minutes for one order. "Decision" marks an entry that waits for the owner's answer first. Each entry says why it is here and why it has its estimate.

The same entries are in `docs/roadmap/roadmap.json`, which `churn dashboard` shows on the roadmap page. Change both together.

## Product

### Two to six hours each

1. **A foreman's session does not outgrow its model.** Estimate: 1 to 2 h. A foreman keeps one session for the whole order and every wake adds to it. On 2027-01-01 two long orders stopped with "foreman failed: the model stopped with reason length": the driver's MCP server order and the skill evaluation, the second after about 36 wakes and a session file of 2.5 MB. Each time the driver renamed the session file aside and sent a recap by hand. To build: before a wake would pass the model's limit, the foreman starts a fresh session from the order's records, and the owner is not asked.
   - Why: An order that splits its steps, which is the advice for a step that fails, is the order most likely to overflow. The block names no fix that an owner can run.
   - Why this estimate: One change where the foreman's wake is built, with a rules test on a session over the limit. The wake prompt already carries the order's tasks.
2. **A large feature goes through design, build and integration in turn.** Estimate: 4 to 6 h, and a design first. Above a size, the curator drafts a chain of orders instead of one: a design order in the architecture lane that settles the open questions and leaves a decision record and the interfaces; the build, whose planner reads them, with a review of each slice instead of one at the end; then an integration order that runs the feature once in a real process. The parts exist: the `architecture` lane, a spike slice, orders that wait for other orders, and slices that land reviewed on a feature branch (ADR 0052, ADR 0053). To decide: what counts as large (the number of slices, a new subsystem, a change to the launch or admission path), how the design reaches the build's planner, and whether the owner sees the design before the build starts.
   - Why: The owner raised it on 2027-01-01 after the skill evaluation. That feature went down the one-order route (ADR 0063) as about 3,200 lines in 31 files. Three of its four failed steps were implementers refusing three times each because a design question was open, and the driver answered them mid-order by cutting scope. Its one review at the end returned 14 required findings, most of them faults where the parts meet, too many for one tester-fixer. The same route took 11 to 35 minutes for each of that day's eight small orders, so the fault is the route for the size, not the route.
   - Why this estimate: A routing rule in the curator, the design's hand-over to the planner, and an ADR; no new orchestrator. The integration stage is of use only once the integration tests are back. It does not fix plan steps that are too big for one attempt, nor the foreman's session limit; those are separate.
3. **The curator drafts a wide mechanical change.** Estimate: 2 to 3 h. It names every file, at most ten for a slice. A change that one command makes and the checks prove needs a route that names a pattern and a proof.
   - Why: The rename to Churn on 2026-12-27 touched 98 files and could not be drafted, so the owner made it outside the factory. Work repositories have renames and migrations of this kind.
   - Why this estimate: A new route in the curator and an ADR.
4. **The driver lands a merge under its grant.** Estimate: 2 to 3 h, after the integration cleanup. The driver's grant landed on 2027-01-01 (`b03c513`, ADR 0132): `churn driver-grant issue` and `revoke`, and six recorded actions through the driver's MCP server: a behavior answer, Hand in, a reply, hold, release and retire task. A merge is not among them. Build a new dispatch for a driver's merge under ADR 0132. To build: the refusals for every change that only the owner may land, and a fast-forward that pins both the target and the proved commit.
   - Why: The owner chose on 2027-01-01 that the grant covers all but protected paths. The merge step failed three attempts and the driver dropped it from the order: it changes the landing path while the integration tests are parked, and a landing is the one action where a mistake puts code on the default branch. Until then the owner merges, or the driver runs `churn merge` on the owner's word.
   - Why this estimate: The plan of the grant order sized it as one step; it needs three or four tasks and rules tests on real Git.
5. **The driver's relay keeps the grant's limits.** Estimate: 1 to 2 h. From the code review of 2027-01-01. A Hand in through the relay (`packages/cli/src/driver-relay.ts`) passes any lane and does not look at defaults the curator took; the console grant refuses both. To build: the relay hands in only on the draft's own lane and refuses a draft with taken defaults the owner has not confirmed, by one rule that both routes call; a replay of a committed action whose wake did not run does the wake, and a failed start is not shown as alive; an action outside the grant's stored actions is refused; one test for each refusal and routing of the relay. The decisions are taken: an explicit lane override is refused, and keys committed before the fix stay replay-only.
   - Why: Until it lands, the driver's grant (ADR 0132) is wider than the owner chose: the lane decides which gates apply. It must land before the grant's first live use.
   - Why this estimate: The plan has five slices, all in the driver's relay and grant files, with rules tests.
   - State: The owner moved it back to the backlog on 2027-01-01 before it started. The order `churn/enforce-driver-grant-limits-and-recover` is drafted and handed in, has no task yet and is held, not cancelled. To go on, run `churn release` on the order; it then waits for `churn/remove-unused-driver-merge-code-and-shar` to land.
6. **One guard for a changed tree around a check.** Estimate: 2 to 3 h, after the integration cleanup. Three mechanisms ask whether files changed while a check ran: `trackedSnapshot` and `held` in `packages/cli/src/checks.ts`, and `CheckedTree` in `packages/cli/src/check.ts`; `verify` is written twice in `packages/cli/src/attempt.ts` and `packages/cli/src/merge.ts`. One check on Codex builds the tree about five times and reads every tracked file twice. One mechanism replaces them, and its refusal names the file. `merge.ts` and `attempt.ts` have clean seams for a split (the proofs, the agent process) and are split in the same work if they are touched.
   - Why: From the code review of 2027-01-01. It changes the merge gate, so it waits until the integration tests prove the gate again.
   - Why this estimate: About 150 changed lines in four files, plus the integration cases of merges and proofs.
7. **Work leaves as a push or a pull request.** Estimate: 3 to 5 h. Decision: the remote, and a review of the history first. One command pushes, and the roster shows how many commits the target is ahead of the remote and which work orders they are. A work repository needs the pull request route. Before the first push of this repository, the owner reviews its history for text that must not be published.
   - Why: A work repository lands changes through pull requests, so without this route Churn cannot be used there. This repository is 92 commits ahead of its remote.
   - Why this estimate: About 2 h for the push command and the roster's field, and 2 to 3 h for the pull request route.
8. **A benchmark for each role, from a repository's own landed orders.** Estimate: 4 to 6 h, after a spike. A landed order holds its request, plan, diff and review findings. A replay gives the cost, the quality and the reliability of a model on a harness for that role, and the role moves to the best of them.
   - Why: Each role's model is chosen by judgement. The lean reviewer spike changed the model and the harness together, so its saving belonged to neither. On 2027-01-01 the implementer stopped nine times and nothing says whether the model or the brief was the cause. Uber builds such a benchmark for every agent and checks it again when models change.
   - Why this estimate: A spike first, on the replay script of `spikes/lean-reviewer`, then a command. Each run spends model tokens.
9. **Onboarding that the driver leads.** Estimate: 4 to 6 h. To find out: what the driver can do faster by reading the repository itself; which questions it must ask the owner first (the checks, the protected paths, the lanes, the conventions); and what it shows while the work runs.
   - Why: The owner found onboarding slow and opaque on two repositories (2026-12-31). `churn onboard` prints a summary and one order ID, and nothing more while the factory is adapted. It is the first thing that the owner of a work repository sees.
   - Why this estimate: Changes to the driver's skill and to what `churn onboard` prints, after the questions are designed.
   - State: The owner set this aside on 2027-01-01 and moved it back to the backlog the same day. The order `churn/lead-onboarding-through-the-driver` has its plan of seven steps and is held, not cancelled; its first step failed three attempts and is too big for one attempt. To go on, run `churn release` on the order and reply with a split of that step.
10. **Other sources of work.** Estimate: 3 to 5 h for each source. GitHub issues and Jira. A backlog file in the repository is read since `bab5022` (`churn curate backlog`, ADR 0131).
   - Why: The owner's goal is to automate day-job work, and that work arrives as issues and tickets. A request is typed by hand today.
   - Why this estimate: One reader for each source, which enters as external text and waits for Hand in.
11. **One `.churn` folder for an installation.** Estimate: 4 to 8 h. One place for the user config, the state, the runtime releases and every project's definition. This is for the personal installation; work gets its own product name. To find out: whether a project may keep `.factory/` in its repository; how a change to a central definition is approved and checked; and how order ids stay apart across projects.
   - Why: The owner asked for it on 2026-12-31. These are in three places now: the config folder, the state directory, and `.factory/` in each repository.
   - Why this estimate: Every floor starts fresh at the first update, so no existing state or config has to move. That removes the migration, which was most of the earlier estimate of 1 to 2 days.

### More than a day

12. **An owner's client outside the terminal.** Estimate: weeks, and a design first. A client of Churn's own, not tied to herdr-app, on a core API with thin adapters. The owner moved it to evaluation on 2027-01-01: the MCP server for the driver comes first, and the local dashboard, `churn console` and the driver session do this work until then.
   - Why: The owner's goal is to run day-job and freelance work from an app, not from terminals (2026-12-30). What the client needs from Churn is clearer once the driver's MCP server exists, because both use the same calls.
   - Why this estimate: Nothing can be estimated before a design.

### No estimate

13. **A worker is held to the files its order names.** Estimate: none. The review is what catches a stray edit.
   - Why: On the fastify trial a worker changed a file outside its order's scope and the change merged. `docs/ONBOARDING.md` names this limit.
   - Why this estimate: No design is chosen.
14. **The factory says which declared settings it does not act on.** Estimate: none. A `.factory/` may declare settings that this runtime does not act on. `churn validate-definition` prints the loader's warnings, and `churn onboard` prints them when it registers a home. Every other load drops them.
   - Why: From the Open Factory Spec spike of 2026-12-26. `docs/ONBOARDING.md` names this limit.
   - Why this estimate: No design is chosen for where else a warning belongs.
15. **Whether the ai-memory tool stays.** Estimate: none. Decision: whether it stays. No worker has asked the memory anything (ADR 0029), and Churn's own factory uses none.
   - Why: A part that no worker uses is one more thing to install, secure and explain on a work machine.
   - Why this estimate: It is a decision, not work.

## This repository

### Two to six hours each

1. **Repair the integration layer until a whole run passes.** Estimate: 2 to 4 h for the seven repair orders, then the owner's whole run. Running since 2027-01-01. The owner lifted the workers' parking in `43cdf718` and ran the whole layer by hand on `09bfa685`: 145 files in about 15 minutes, with the logs in `.hc-reports/`, which Git ignores. `packages/agents`, `packages/hc` and `packages/wt` passed. `packages/cli` failed 62 of 1,492 tests in 21 files, and `packages/definition` failed 1 of 203. About 50 of the failures are expectations that an intended change left stale. Seven work orders repair them, each on its own files: `driver-skill` (23 tests); the release fixtures and their shared helper `packages/cli/test/release-env.ts` (15); the starter's architecture lane (4); the Codex worker tests, where the cancel case may be a product fault (12); `recordTables`, which missed the tables of the driver sessions and the isolated runs, so a move left their rows behind (2, a product fix, with its guard moved to the rules layer); six small text and shape tests (6); and the `proofs` case of a check that changes files (1). After they land, four behaviors that have no real-process case get one each: `churn driver-mcp` as a server on standard input and output, a cut and then an update by tag through the command, the launch of `churn driver --harness codex`, and one `churn skill-eval` preview. Then the owner runs the whole layer again. When it passes, the owner sets `fullEveryMerges` back to 10 in `.factory/factory.yaml`. The ledgers `merge-integration-coverage.md`, `lanes-integration-coverage.md` and `features-integration-coverage.md` in `docs/architecture/` list the rules that only an integration case proves. The first `churn update` runs the candidate's integration check, so this comes before it.
   - Why: No `churn update` and no release passes while the layer fails. Until a whole run passes, nothing proves what only a real process shows: crash recovery, signals, two merges at once, and real Git, `wt` and `hc`.
   - Why this estimate: The causes are known from the owner's run. The cleanup orders of the same day took 11 to 36 minutes each, and integration runs take turns in the project's test line.

### More than a day

2. **Rules and decisions as typed data, with the documents generated from it.** Estimate: days. Decision: parked by the owner on 2026-12-28. One piece of work: a rules registry and a new decision practice. `docs/rules-catalogue.md` exists. Decided for the registry: one JSON Lines file for each area in `docs/rules-registry/`, with JSON Schema files, the fields `enforcingExport`, `provingTests`, `appliesWhen`, `replacesRuleIds` and `ownerAccepted`, and the ADR index generated inside `docs/adr/README.md`.
   - Why: Churn is built by agents, and they read rules more reliably as checked data than as prose: the catalogue took five reviews because a model typed every entry and line citation by hand.
   - Why this estimate: It rewrites how 125 ADRs and 204 rules are kept.

### No estimate

3. **A model for each of this factory's roles, chosen by the benchmark.** Estimate: after the benchmark. The planner and the reviewer run on `gpt-6.2-sol` and the build roles on `gpt-6.1-terra`, by the owner's choice of 2026-12-31.
   - Why: The choice has no measurement behind it yet.
   - Why this estimate: It is a change of values in `.factory/`, once the benchmark exists.

## Parked by the owner

- **Lean, purpose-built workers on pi or a custom harness** (2026-12-31). Workers stay on Claude Code and Codex. The evidence is in `spikes/lean-reviewer/REPORT.md`.
- **A compact of the driver's session after 4.5 minutes idle** (2027-01-01). Discarded by the owner, who looks for another route. Nothing outside a running Claude Code session can start a compaction, a hook cannot run a command, and a scheduled prompt that carries `/compact` arrives as plain text: the driver saw this on 2027-01-01 with a cron job and with a loop wakeup, both in a background session of Claude Code 2.1.358, and the documentation says the same. On a subscription the cache lives one hour and Claude Code compacts after about an hour idle by itself; the gain is on a 5-minute route such as a gateway. Routes not built: Claude Code's own `autoCompactWindow` set in the driver's launch settings, and for Codex an outside watchdog that calls `thread/compact/start` on the app-server. The spike's report is on the branch `churn-feature/compact-idle-claude-code-driver-sessions-22be55f4` under `spikes/driver-idle-compact/`; the feature's other two orders are cancelled.

## Not verified yet

These paths have run only in tests. They are not a test plan: real work reaches each of them in time, and it is handled then. If a work order blocks or behaves oddly, look here first. The evidence is the order's reason in the roster, and `wake.log` and `merge.log` under `<state>/orders/<slug>/`.

- pi with a real model error or a used-up allowance.
- A live skill evaluation (`churn skill-eval`, ADR 0141, landed in `a5bf1b6c`, guide in `docs/skill-evaluation.md`). No model trial has run: the first live evaluation is the owner's, after an update. Its review found 14 faults; the fixes landed with a direct test each and the unit and rules layers as proof, and no second review, because a one-order feature is reviewed once. An interrupted evaluation leaves its throwaway checkout beside the repository for the owner to remove; the command names it. `AGENTS.md` does not yet list the database module `isolated-runs`.
- The cleanup from the code review of 2027-01-01 (eight orders, `b22d74c2` to `dffdc0f3`) was proved by the typecheck and the unit and rules layers only. The integration tests were parked, so none of it has run in a real process: the driver's MCP server over stdio, `churn release cut` followed by `churn update` by tag, a Codex worker's `git mv`, and the waste flags on a real floor's records.
- A Codex session that the provider ends at the limit of the allowance (ADR 0121).
- A live Codex driver session (`churn driver --harness codex`, ADR 0136, landed in `75e28b2`). The first live trial is the owner's, after an update. It must show which provider route the session takes, since the Codex home's configuration and `.env` can change it; that interactive Codex accepts the `-c` overrides for the project's MCP server and the instructions; and whether the foreground wait ends within one command.
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
