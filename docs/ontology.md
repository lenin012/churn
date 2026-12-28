# Ontology

The [vocabulary](adr/README.md#vocabulary) defines each word. This file maps how the things relate, which states each can be in, and what each surface calls them. If the two disagree, the vocabulary wins.

## The map

Each line holds the lines indented under it.

```
installation                      one user config, with a side (work or personal)
├─ runtime release                the commit of Churn that it runs, once the owner has taken one
└─ project                        one registered code repository and its factory
   ├─ factory                     the declared team and workflow: .factory/
   │  ├─ role                     workers/<name>/: curator, lead, foreman, planner, implementer, reviewer, tester-fixer, spiker
   │  ├─ blueprint                the stages an order passes through, each with one role
   │  ├─ check                    a declared command, judged by its exit code
   │  ├─ runner                   where commands run: runners/<name>.yaml
   │  └─ protected path           a path only the owner's merge may change
   ├─ project home                a Git repository outside the code that holds the factory, with its approved commit
   ├─ request                     the owner's rough words for the curator
   │  ├─ entry                    questions, an answer, or a draft
   │  └─ feature                  a handed-in draft of several slices
   │     ├─ slice                 one work order of the feature
   │     ├─ feature target        the branch the slices land on
   │     └─ landing order         the work order that lands the feature target
   ├─ work order                  one goal and how to know it is done
   │  ├─ task                     one piece, for one role
   │  │  └─ attempt               one run of the task by a worker, in one terminal
   │  │     └─ proof              the record of one check on one commit
   │  ├─ event                    an input, an attempt's end, or a failed merge; each starts one foreman run
   │  ├─ hold                     the owner's stop on the order
   │  ├─ wait                     another order that this one waits for
   │  └─ merge                    the landing in progress, with its turn in the test line
   ├─ test line                   the project's one queue of final landings
   ├─ outbox                      what the factory did, in order, for other programs
   └─ grant                       what the owner allowed Autopilot to do
      └─ delegated work           a request or order that Autopilot moves on
```

A project is not stored as a row: every record carries the repository's path. A work order made with `churn order` or `churn start` has no request.

## How work moves

1. The owner gives a **request**. The curator asks **questions** or proposes a **draft**.
2. The owner **hands in** the draft. It becomes one **work order**, or a **feature** of several.
3. The foreman gives the order **tasks**. A **worker** runs each task as an **attempt**.
4. An attempt ends with a report and its **proofs**. A **review** reads the whole change.
5. The **merge** takes its turn in the **test line**, runs every declared check on the commit, and lands exactly that commit on the merge target.

## States

| Thing | States | Changed by |
|---|---|---|
| request | `running`, `asked`, `drafted`, `failed`, `handed_in`, `discarded` | the curator's run; `curate answer` returns it to `running`; `curate hand-in` or `curate discard` ends it |
| work order | `open`, `blocked`, `merged`, `cancelled` | the foreman blocks it; `say`, a grant or a failed merge reopens it; `merge` lands it; `cancel` ends it |
| task | `waiting`, `running`, `passed`, `failed` | its attempts; `retire-task` marks a failed task retired |
| attempt (its result) | `running`, `reported`, `no_report`, `over_minutes`, `over_diff`, `lost`, `not_started`, `stopped` | the wrapper around the worker; a hold or a cancel stops it |
| merge | `waiting` (for its turn), `checking` | `merge`, by the owner or the foreman |
| hold | in effect until `release`, or until the order it names is merged | `hold`, `release`, `cancel` |
| grant | `active`, `paused`, `revoked`, `expired` | the owner, in the owner console |
| intent | `pending`, `done`, `stale`, `refused` | supervision |

A work order has no state for "running" or "ready". Both are read from its tasks, its merge and `mergeable`.

## One thing, by surface

| Thing | Studio | Dashboard | CLI | JSON |
|---|---|---|---|---|
| project | Project | project | `--repo`, `factories` | `repos[].repo`, `factories[].repo` |
| the owner must act | Needs you | Needs you | | `state: blocked` with `ownerAction` |
| the owner's reply to an order | Reply | Reply | `say` | `ownerAction.kind: reply` |
| sending a change back (a revision) | | | `say` | `ownerAction.kind: merge` |
| answering the curator | Answer; Retry after a failure | | `curate answer` | request `asked` or `failed` |
| a task or merge is running | In progress | running | | task `running`, `foreman`, `merge` |
| open work that needs nobody | Waiting | waiting, held | | `open` and none of the above |
| landed | Completed, Merged | Landed | `merge` | `state: merged`, `mergedCommit` |
| the six steps of an order | stations: Request, Plan, Build, Review, Test, Gate | the same, lower case | | read from task roles and `merge` |
| a group of terminals | Workspace | | | |
| another computer | Machine; "This computer" | "This machine" | `hc machine` | `x-churn.machine` |

Stations are read, not stored: planner and spiker are Plan, reviewer is Review, tester-fixer is Test, every other role is Build, and Gate is the merge.

## Words with one meaning

The owner settled these on 2026-12-28. Each word has only the meaning given.

| Word | Its one meaning | Say instead, for the other things |
|---|---|---|
| project | one registered code repository with its factory: what the owner picks and sees | repository for the Git repository alone; factory for the declared team and workflow alone |
| workspace | a group of terminals in Herdr | package for a part of this repository |
| line | only in "test line" | the floor for a project's open work; stations for one order's row; a lane for a specialised route |
| Needs you | nothing moves until the owner acts | Waiting for a ready order that the factory merges by itself |
| hold | the owner's hold on one work order | allowance hold, always in full |
| approval | a review's outcome | "approve the home commit", in full; "merge" for the owner's own merge, never "approve the merge" |

## Words that still have two meanings

Context tells them apart. Name the thing when it could be unclear.

| Word | Meanings |
|---|---|
| open | a work order's state; a decision packet's state |
| waiting | Studio's group of open work that needs nobody; a task's state; a merge waiting for its turn |
| blocked | a work order's state; a terminal agent that waits for input |
| worker | a live agent session; the spec's name for the folder that declares a role |
| stage | a step of the blueprint; a step of the roadmap |

## Where the code does not follow this yet

- The dashboard calls a project's open work "The line".
- The dashboard lists every ready open order under "Needs you" with Merge.
- The roadmap page says "Waits for you".
- `docs/plan/BACKLOG.md` uses the former command name `sf`.
