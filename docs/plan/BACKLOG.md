# Backlog

Churn runs software work for its owner through coding agents, and the owner decides from an app, not from a terminal. The next goal is readiness for work repositories: a low cost for each task, a release cycle, and a factory that a new repository takes up without help. An entry stays here only if it serves that. Remove an entry when it is done.

The backlog has two parts. **Product** is what every repository with a Churn factory gets: the runtime in `packages/` and the starter factory in `packages/cli/assets/starter-factory/`. **This repository** is work on Churn's own checkout, its tests and its `.factory/`, which no other repository receives.

Each part is in the order of its estimates, shortest first. An estimate is floor time in the factory until the change lands, and is the driver's guess from the orders that landed on 2026-12-31 and 2027-01-01: 10 to 78 minutes for one order. A landing reaches an installation only with the owner's next `churn update`. "Decision" marks an entry that waits for the owner's answer first.

## Product

### Under one hour each

1. **A roster for one project and its open orders.** About 0.5 h. `churn roster --json` prints every project and every order, 13 MB on this machine, and the caller must filter it. A driver that does not filter pays for all of it on every read.
2. **The hc driver reports a failed start of `hc`.** About 0.5 h. `connect()` in `packages/hc/src/index.ts` ignores the child's `error` and waits for its stdout to end. With no `hc` program, `hc.events().next()` never settles.
3. **A repeated `churn_check` after an edit gives a new verdict.** About 0.5 h. A Codex worker that repeats the check after it edits can get the earlier verdict.
4. **Progress from a long check for a Codex worker.** About 1 h. The request is written and the owner holds it.
5. **Codex workers run side by side after a pause.** About 1 h. Decision: it changes ADR 0121. A reading of the Codex allowance is fresh for five minutes after a Codex session ends. After a longer pause the next start is on `slow`, however little of the allowance is used.

### One to two hours each

6. **An incomplete implementer step keeps its work.** Decision. An implementer that reports its step incomplete leaves its work uncommitted, and three such attempts block the order, though each added correct work. Seen on 2027-01-01 with a plan that asked for more than the request, and with a brief that marked a needed file as read-only.
7. **A one-order feature goes on after its tester-fixer uses up its attempts.** Decision: it changes ADR 0063. Nothing reviews or fixes after the tester-fixer, so the order stays blocked until the owner cancels it.
8. **A Codex worker reads its own diff and Git refs.** It cannot read its full diff, cannot read Git refs or the state to check where a figure comes from, and `git -C <folder>` is refused.
9. **`churn report` explains a change in cost.** The price per landing of two periods is split into runs per step, tokens per run and price per token, with nothing left unexplained.
10. **A check that edits tracked files** changes the tree for the checks after it, while their proofs name the commit.
11. **A signing key that asks for a passphrase or a touch** stops a merge or an attempt's start at the 2 minute limit.
12. **Reasoning effort and a sub-agent model for each role.** A role declares both, and the launch applies them. Output and reasoning tokens cost several times the input rate. A sub-agent model is for search only: a small model never plans, reviews or writes code.

### Two to six hours each

13. **A waste report from recorded sessions.** 2 to 3 h. `churn report` flags each pattern of waste with its cost and a remedy: attempts that ended incomplete, a large tool result billed again on every turn, a fixed prefix that is too big, a cold start where a warm one was possible, and refused calls.
14. **Feedback from the agents.** 2 to 3 h. An agent says what blocked it, what it worked around and what it wished it had (owner, 2026-12-31). The note is a short, optional part of each final report, stored with the attempt and shown as one ledger in `churn report`, beside the counted signals for the same attempts. It advises and changes nothing by itself. Its text is data, never instructions. To find out: the kinds of wish, and how a wish is matched to a measured fault, because a model tends to ask for more access.
15. **The driver's cost in the report, then a Codex driver.** 2 h, then 3 to 4 h and the owner's word for a live trial. `churn driver` starts only a Claude Code session, and no driver session's tokens are recorded (owner, 2026-12-31). Wanted for the work baseline, where every token is billed. To find out: how a Codex driver learns that the factory needs it; whether the driver's cost is its own line or part of the price per landing; and whether a filter on command output, such as rtk, lowers it. `churn report` also has runs with no price, which the baseline must not hide.
16. **The starter factory offers layered checks and more lanes.** 2 to 4 h. Decision. `churn onboard` writes the lanes `build` and `line-assembly` and four plain checks. Layered checks and the lanes `architecture`, `integration` and `rules-testing` exist only in this repository's `.factory/`.
17. **The curator drafts a wide mechanical change.** 2 to 3 h. It names every file, at most ten for a slice. A change that one command makes and the checks prove needs a route that names a pattern and a proof.
18. **A delegation toggle that the floor respects.** 3 to 4 h. Decision. The owner hands the driver delegation in words, and the floor does not know it. To find out: where the toggle is set and how it ends; which stops it covers and which stay the owner's alone (`churn home approve`, `churn update`, a push, spending API credit); and how the record shows that the driver acted.
19. **Work leaves as a push or a pull request.** 3 to 5 h. Decision. One command pushes, and the roster shows how many commits the target is ahead of the remote and which work orders they are. A work repository needs the pull request route. Before the first push of this repository, the owner reviews its history for text that must not be published.
20. **A benchmark for each role, from a repository's own landed orders.** 4 to 6 h, after a spike. A landed order holds its request, plan, diff and review findings. A replay gives the cost, the quality and the reliability of a model on a harness for that role, and the role moves to the best of them. Each run spends model tokens.
21. **Onboarding that the driver leads.** 4 to 6 h. The owner found onboarding slow and opaque on two repositories (2026-12-31). To find out: what the driver can do faster by reading the repository itself; which questions it must ask the owner first (the checks, the protected paths, the lanes, the conventions); and what it shows while the work runs.
22. **A release cycle.** 4 to 8 h. Decision. The owner wants one before any work repository is onboarded (2026-12-31). `churn update` selects a runtime release built from a commit of the source checkout (ADR 0082). There are no versions, no notes of what changed and no published artifact. To find out: what a release is, what must pass before one is cut, how an installation learns of one and rolls back, and how a second product name shares the code.
23. **Other sources of work.** 3 to 5 h for each source: a backlog file in the repository, then GitHub issues and Jira.

### More than a day

24. **One `.churn` folder for an installation.** 1 to 2 days. The owner wants one place for the user config, the state, the runtime releases and every project's definition (2026-12-31). This is for the personal installation; work gets its own product name. To find out: whether a project may keep `.factory/` in its repository; how a change to a central definition is approved and checked; how order ids stay apart across projects; and how the existing state moves without losing records.
25. **An owner's client outside the terminal.** Weeks, and a design first. The owner's goal is to run day-job and freelance work from an app (2026-12-30). The client is Churn's own and is not tied to herdr-app: a core API with thin adapters, and MCP for the driver. The local dashboard and the driver session do this work until then.

### No estimate

- **A worker is not held to the files its order names.** The review is what catches a stray edit.
- **The ai-memory tool.** No worker has asked it anything (ADR 0029). Decide whether it stays before a work repository is onboarded.

## This repository

1. **Delete `docs/plan/PLAN.md`.** Minutes, on the owner's word. It is the v0.1 design, which ADR 0025 replaced, and `AGENTS.md` points agents to it.
2. **A short test cycle.** Running. Churn's rules are tested in-process in `unit` and `rules` at every landing. `integration` holds the contract tests of the `wt` and `hc` stand-ins, a few whole flows, and what needs a real process. Each area of `packages/cli/test/integration` is mapped against the process-free tests in one order of about 0.5 h, and each gap that a ledger lists becomes an order of 0.5 to 1 h in the lane `rules-testing`. Seven areas are left after merge, lanes and features, about 4 h.
3. **A model for each of this factory's roles, chosen by the benchmark.** After product entry 20.
4. **Rules and decisions as typed data, with the documents generated from it.** Days. Parked by the owner (2026-12-28). One piece of work: a rules registry and a new decision practice. `docs/rules-catalogue.md` exists. Decided for the registry: one JSON Lines file for each area in `docs/rules-registry/`, with JSON Schema files, the fields `enforcingExport`, `provingTests`, `appliesWhen`, `replacesRuleIds` and `ownerAccepted`, and the ADR index generated inside `docs/adr/README.md`.

## Parked by the owner

- **Lean, purpose-built workers on pi or a custom harness** (2026-12-31). Workers stay on Claude Code and Codex. The evidence is in `spikes/lean-reviewer/REPORT.md`.

## Not verified yet

These paths have run only in tests. They are not a test plan: real work reaches each of them in time, and it is handled then. If a work order blocks or behaves oddly, look here first. The evidence is the order's reason in the roster, and `wake.log` and `merge.log` under `<state>/orders/<slug>/`.

- pi with a real model error or a used-up allowance.
- A Codex session that the provider ends at the limit of the allowance (ADR 0121).
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
