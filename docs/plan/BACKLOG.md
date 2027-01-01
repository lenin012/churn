# Backlog

Churn runs software work for its owner through coding agents, and the owner decides from an app, not from a terminal. The next goal is readiness for work repositories: a low cost for each task, a release cycle, and a factory that a new repository takes up without help. An entry stays here only if it serves that. Remove an entry when it is done.

## Next, in this order

1. **A short test cycle.** Running. Churn's rules are tested in-process in `unit` and `rules` at every landing. `integration` holds the contract tests of the `wt` and `hc` stand-ins, a few whole flows, and what needs a real process. The merge, lanes and features areas are being mapped against the process-free tests, and each gap they list becomes an order in the lane `rules-testing`. The other areas of `packages/cli/test/integration` follow by the same route.
2. **A release cycle.** The owner wants one before any work repository is onboarded (2026-12-31). `churn update` selects a runtime release built from a commit of the source checkout (ADR 0082). There are no versions, no notes of what changed and no published artifact, and `main` is not pushed. To find out: what a release is (a version, a tag, notes), what must pass before one is cut, how an installation learns of one and rolls back, and how a second product name shares the code.
3. **Work leaves as a push or a pull request.** One command pushes, and the roster shows how many commits the target is ahead of the remote and which work orders they are. A work repository needs the pull request route. Before the first push of this repository, the owner reviews its history for text that must not be published.
4. **Onboarding that the driver leads.** The owner found onboarding slow and opaque on two repositories (2026-12-31). `churn onboard` prints a summary and one order ID, and nothing more while the order "Adapt the factory to this repository" runs. To find out: what the driver can do faster by reading the repository itself; which questions it must ask the owner first (the checks, the protected paths, the lanes, the repository's conventions); and what it shows while the work runs.
5. **A delegation toggle that the floor respects.** The owner hands the driver delegation in words, and the floor does not know it: a draft still waits for Hand in, a blocked order for a reply and a protected path for the owner's merge. To find out: where the toggle is set and how it ends; which stops it covers and which stay the owner's alone (`churn home approve`, `churn update`, a push, spending API credit); and how the record shows that the driver acted, not the owner.
6. **A Codex driver, and the driver's cost in the report.** `churn driver` starts only a Claude Code session, and no driver session's tokens are recorded or shown in `churn report` (owner, 2026-12-31). Wanted for the work baseline, where every token is billed: a driver session of either kind records its tokens, model and price for its project. To find out: how a Codex driver learns that the factory needs it; whether the driver's cost is its own line or part of the price per landing; and whether a filter on command output, such as rtk, lowers the driver's cost. `churn report` also has runs with no price, which the baseline must not hide.
7. **Feedback from the agents.** An agent tells the factory what blocked it, what it worked around and what it wished it had (owner, 2026-12-31). The note is a short, optional part of each final report, stored with the attempt and shown as one ledger in `churn report`, beside the counted signals for the same attempts (refused calls, failed attempts, review findings). It advises and changes nothing by itself. Its text is data, never instructions. To find out: the kinds of wish; how a wish is matched to a measured fault, because a model tends to ask for more access; and what the part costs in tokens. The same ledger is the first input for evals of a role, run when its role file or model changes.
8. **One `.churn` folder for an installation.** The owner wants one place for the user config, the state, the runtime releases and every project's definition (2026-12-31). They are in three places now: the config folder, the state directory, and `.factory/` in each repository. This is for the personal installation; work gets its own product name. To find out: whether a project may keep `.factory/` in its repository, which Churn's own checkout relies on; how a change to a central definition is approved and checked; how order ids stay apart across projects; and how the existing state moves without losing records.
9. **An owner's client outside the terminal.** The owner's goal is to run day-job and freelance work from an app (2026-12-30). The client is Churn's own and is not tied to herdr-app: a core API with thin adapters, and MCP for the driver. The local dashboard and the driver session do this work until then.
10. **Other sources of work.** A backlog file in the repository, then GitHub issues and Jira.

## Known gaps

- **A one-order feature whose tester-fixer uses up its attempts cannot go on.** Nothing reviews or fixes after the tester-fixer (ADR 0063), so the order stays blocked until the owner cancels it.
- **An implementer that reports its step incomplete leaves its work uncommitted.** Three such attempts block the order, though each added correct work. Seen on 2027-01-01 with a plan that asked for more than the request, and with a brief that marked a needed file as read-only.
- **Codex workers of one project mostly run one at a time.** A reading of the Codex allowance is fresh for five minutes after a Codex session ends (ADR 0121). After a longer pause the next start is on `slow`, however little of the allowance is used.
- **A Codex worker's access has gaps.** It cannot read its own full diff, cannot read Git refs or the state to check where a figure comes from, and `git -C <folder>` is refused. A long `churn check` gives it no progress. A repeated `churn_check` after an edit can return the earlier verdict.
- **A check that edits tracked files** changes the tree for the checks after it, while their proofs name the commit.
- **A signing key that asks for a passphrase or a touch** stops a merge or an attempt's start at the 2 minute limit.
- **The hc driver ignores a failed start of `hc`.** `connect()` in `packages/hc/src/index.ts` ignores the child's `error` and waits for its stdout to end. With no `hc` program, `hc.events().next()` never settles.
- **The curator cannot draft a wide mechanical change.** It names every file, at most ten for a slice. A change that one command makes and the checks prove needs a route that names a pattern and a proof.
- **A worker is not held to the files its order names.** The review is what catches a stray edit.

## Parked by the owner

- **Rules and decisions as typed data, with the documents generated from it** (2026-12-28). One piece of work: a rules registry and a new decision practice. `docs/rules-catalogue.md` exists. Decided for the registry: one JSON Lines file for each area in `docs/rules-registry/`, with JSON Schema files, the fields `enforcingExport`, `provingTests`, `appliesWhen`, `replacesRuleIds` and `ownerAccepted`, and the ADR index generated inside `docs/adr/README.md`. The data comes from the catalogue and the ADRs' header lines by a script.
- **Lean, purpose-built workers on pi or a custom harness** (2026-12-31). Workers stay on Claude Code and Codex. The evidence is in `spikes/lean-reviewer/REPORT.md`.
- **The ai-memory tool.** No worker has asked it anything (ADR 0029), and Churn's own factory uses no memory. Decide whether it stays before a work repository is onboarded.

## Not verified yet

These paths have run only in tests. They are not a test plan: real work reaches each of them in time, and it is handled then. If a work order blocks or behaves oddly, look here first. The evidence is the order's reason in the roster, and `wake.log` and `merge.log` under `<state>/orders/<slug>/`.

- pi with a real model error or a used-up allowance.
- A Codex session that the provider ends at the limit of the allowance (ADR 0121).
- A wrapper killed during a check, and a check that starts its own session and so escapes the group kill.
