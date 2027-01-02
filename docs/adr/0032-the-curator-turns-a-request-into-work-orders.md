# 0032: The curator turns a request into work orders

- Status: accepted
- Date: 2026-12-25
- Supersedes: nothing. It fills in [0025](0025-no-daemon-tables-events-herdr-app.md), [0026](0026-the-foreman-is-pi-run-per-event.md) and [0027](0027-intake-wakes-and-the-foremans-three-tools.md), and replaces the parts of them listed under "What changes in earlier ADRs".
- Changed in part by: [0046](0046-external-requests-wait-for-hand-in.md) and [0092](0092-the-owner-can-discard-an-unhanded-request.md) (proposed)
- Affected by [0093](0093-the-owner-confirms-feature-cancellation.md) (proposed).
- Affected by [0052](0052-slices-land-on-a-feature-branch.md) (proposed).
- Related: [0054](0054-the-roster-groups-a-features-orders.md) (proposed) shows a feature's work orders as one group.
- Affected by [0057](0057-cancellation-releases-lead-waits.md) (superseded by 0093).
- Affected by [0081](0081-one-factory-can-declare-lanes.md) (proposed).
- Affected by [0158](0158-record-feedback-from-every-agent-role.md) (proposed).

## Context

The owner writes each work order by hand, with its goal and its done condition, and splits a large feature alone. The owner wants to hand in a rough request and be asked only what the repository cannot answer.

`spikes/pi-curator` tried this with pi on five requests with a known result. On the largest case in this repository, Haiku 5.5 named 5 of the 20 real files and Sonnet 5.6 named 15. Questions and an outline cost 0.25 to 0.45 US dollars per feature on Sonnet.

## Decision

**The curator is a role of its own, run by pi.** A repository declares it in `.factory/workers/curator/worker.md`, with its harness (`pi`), model and instructions. It takes no setting from the foreman. The folder name marks it, because the spec's `workerRole` has no value for it and the spec's schemas stay unchanged ([0004](0004-open-factory-spec.md)). It is never a worker: no blueprint stage uses it, and the foreman cannot give it a task. A factory without a curator still works; only `sf curate new` refuses it, and says what to add. This repository's curator runs on `anthropic/claude-sonnet-5-6`.

**It reads the repository and changes nothing.** Its tools are `read`, `grep`, `find` and `ls`, plus tools that propose a draft or ask the owner. It reads the main checkout as it is, and code refuses every path outside it. pi loads only what the role declares, as in ADR 0026. A run has a time limit.

**Four commands carry a request.** They are for the herdr-app mods, like `sf order` and `sf say`.

| Command | What it does |
|---|---|
| `sf curate new` | Stores a request, starts a detached curator run, and returns at once. |
| `sf curate answer` | Stores the owner's answer, continues the request's pi session in a detached run, and returns at once. It also revises waiting drafts and retries a failed request. |
| `sf curate hand-in` | Creates the work orders of the waiting drafts. A second hand-in creates nothing. |
| `sf curate list --json` | Prints every request with its state. |

Requests, questions, answers and drafts are rows in the tables of ADR 0025. One run at a time works on a request, under a lock for that request. A run ends with questions, one work order, a feature, or an error with its reason.

**Code checks every draft before it is stored.** Evidence must quote a line that is in the named file, paths must exist or be new as the draft says, and a superseded ADR is refused. A feature is a list of at least two slices in merge order, with these rules:

- A slice names at most 10 files. A repository may set another limit; the setting for it is not decided here.
- Two slices that name the same file must be ordered: one waits for the other.
- A slice that proves itself with a test touches or adds that test.
- A single work order over the limit must become a feature.

**The repository says what the curator must ask.** The settings are in `.factory/factory.yaml`:

- `x-sf.curator.mustAsk` lists the kinds of decision that the curator may not guess: `public_name`, `breaking`, `behavior`, `placement`, `internal`. With none set, it is `public_name` and `breaking`.
- `x-sf.curator.publicNames` lists regular expressions. A match in a draft is a public name. If neither the repository nor the owner's answers contain it, the draft is refused and the curator must ask.

Any other guess is allowed, and the draft records it in `assumptions`.

**What rests on a guess waits for the owner.**

| Draft | What happens |
|---|---|
| One work order, no assumptions | The curator run hands it in at once. |
| One work order with an assumption of any kind | It waits for "Hand in". |
| A feature, with or without assumptions | It waits for one "Hand in", which covers all its slices. |

**Each slice becomes a work order, with no second curator step.** Its goal is the slice, the feature's need and the owner's decisions. The planner grounds it in the repository when it starts. A single draft becomes a work order whose goal is the whole draft and the owner's answers. None of these work orders is direct.

**A work order waits until the ones it depends on have merged, then starts by itself.** Independent ones run in parallel. The merge wakes the orders that no longer wait, and a reconcile does the same if that wake was lost. If a dependency is blocked or cancelled, the order keeps waiting and shows what it waits for.

## What changes in earlier ADRs

| ADR | It said | Now |
|---|---|---|
| 0025 | Work orders run in parallel. | Those that depend on another wait for its merge. |
| 0025 | The dispatcher runs when an order is submitted, when a worker exits, and when the owner asks. | A merge also starts the orders that waited for it. |
| 0026 | The foreman is the only role that pi runs, and it has no file tool. | The curator is a second pi role and may read files. The foreman still may not. |
| 0026 | The foreman's tools and the wrapper are the only writers to the tables. | The `sf curate` commands and the curator's run write requests and drafts, and create work orders. |
| 0027 | Intake is two commands, and the mods call nothing else. | `sf order` and `sf say` stay, and the four `sf curate` commands join them. |
| 0027 | A wake handles every unsettled event of its order, and an idle open order is blocked. | A wake leaves the events of an order that waits for a merge unsettled, and does not block it. |

The rest of the three ADRs stands, including the planner's task first in every order that is not direct.

## Consequences

- The owner writes a rough request, answers questions, and presses "Hand in" at most once for each version of a draft.
- A single draft with no guesses starts work before the owner has read it. A guess that the curator does not record goes unseen.
- A slice is an outline. By the time it starts, earlier slices have changed the code, so the planner may find that its files are wrong.
- A dependency that never merges holds every order behind it. Nothing times out.
- The curator sees the main checkout with the owner's uncommitted changes. The confinement is to the folder, not to what git tracks, so a secret in an ignored file there can reach the model.
- No command discards a request.
- The tables need migrations for requests and for the dependencies between orders. An `sf` from before them refuses the file.

## Alternatives considered

- **Run the curator with the foreman's settings.** The two need different tools and may need different models. It lost to a role that each repository declares.
- **Mark the curator with an existing `workerRole`, such as `triage`.** It gives a spec value a meaning of our own, which ADR 0004 forbids.
- **A second curator run that details each slice**, as the spike's `--feature` and `--slice` do. The planner already reads the repository when the order starts, so it would be paid for twice.
- **Mark the slices direct and skip the planner.** An outline is written before the slices ahead of it merge, so something must ground it in the code as it then is.
- **Make every draft wait for "Hand in".** It adds a step for the owner where nothing is left to decide.
- **Run the curator on a cheaper model.** Haiku 5.5 missed 15 of 20 files on the largest case.
