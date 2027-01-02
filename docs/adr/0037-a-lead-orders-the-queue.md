# 0037: A lead orders the queue of work orders

- Status: accepted
- Date: 2026-12-26
- Supersedes: nothing. It fills in [0026](0026-the-foreman-is-pi-run-per-event.md) and [0032](0032-the-curator-turns-a-request-into-work-orders.md), and replaces the parts of them listed under "What changes in earlier ADRs".
- Affected by [0158](0158-record-feedback-from-every-agent-role.md) (proposed).

## Context

Nothing orders work orders that come from different requests. The curator sees one request at a time, every order that is handed in starts as soon as a worker is free, and orders that change the same code meet only at the merge.

On 2026-12-26 ten small requests were sent together. Three each add a field to `sf roster --json` and edit both roster mods, one of those renames a field that the other two copy, and two others extend the same reconcile. Nothing would have ordered them.

The owner asked for an order of precedence "based on rework cost": what it costs if an order runs now and has to be redone, not how important it is. It must be economical with tokens, be evaluated again as work comes in, and be a role with judgment, "like a scrum master or a tech lead", not ordering rules in code.

## Decision

**The lead is a role of its own, run by pi.** A repository declares it in `.factory/workers/lead/worker.md`. The folder name marks it, as it marks the curator. It runs once per occasion and is not kept running. It is never a worker.

The roles divide the work so:

| Role | Takes | Decides |
|---|---|---|
| curator | one request and the repository | what the work is |
| lead | every open work order | what waits for what |
| foreman | one work order | who works on it next |

**It reads no repository.** Its whole input is a digest that code builds from the database.

**Its one tool is `set_waits`.** For every order that has not started, meaning that it has no attempt yet, the lead says either that it starts now or which orders it waits for. Each answer has one sentence of reason.

**Running is the default.** An order waits only when running it now would likely be redone, because it:

- changes files that another order changes,
- reads a name or shape that another order changes, or
- builds on what another order adds.

**It runs when the queue changes.** That is when orders are handed in, by `sf order` or by the curator's hand-in, and again when an order merges or blocks while unstarted orders remain. Each run replaces the lead's earlier waits for the unstarted orders. There is no model call with fewer than two open orders, or with no unstarted order.

**Code holds its limits.**

- It never changes a started order or an order's text, and it never merges.
- The waits between a feature's slices stay. The lead only adds waits to them.
- A set of waits that makes a cycle is refused.

**If its run fails, orders start as before,** and the failure is logged.

**The roster gives the reason.** Each entry of `waitsFor` in `sf roster --json` has `reason`: the lead's sentence, or null for a wait between the slices of a feature.

**The owner can overrule it.** `sf release <order id>` drops the lead's waits for that order and keeps the lead from holding it again. Waits between slices stay.

**A factory without a lead works as before.**

## What changes in earlier ADRs

| ADR | It said | Now |
|---|---|---|
| 0026, as changed by 0032 | pi runs two roles, the foreman and the curator. | The lead is a third. Like the foreman, it has no file, shell or network tool. |
| 0026, as changed by 0032 | The foreman's tools, the wrapper, the `sf curate` commands and the curator's run write to the tables. | `set_waits` writes the lead's waits, and `sf release` drops them. |
| 0032 | An order waits only for the orders its draft says it depends on, and independent ones run in parallel. | An order also waits for those the lead names, which may come from another request. |
| 0032 | The merge wakes the orders that no longer wait. | It still does. While unstarted orders remain, the lead also runs again and may change its waits. |
| 0032 | If a dependency is blocked, the order keeps waiting. | That stands for waits between slices. When an order blocks, the lead runs again and may drop or change its own waits. |
| 0032 | Intake is `sf order`, `sf say` and the four `sf curate` commands. | `sf release` joins them. |

The rest of both ADRs stands.

## Consequences

- Orders that would redo each other's work run one after the other, and the roster says why.
- Cost: a model call each time the queue changes and the lead has something to decide. The digest and the rule on when to call keep it small.
- Cost: the lead judges from the digest, not from the code. It can miss a conflict, which then shows at the merge as today, or hold an order that could have run.
- Cost: an order that the lead holds for a blocked one keeps waiting until a run of the lead drops the wait, the blocked order merges, or the owner runs `sf release`. Nothing times out.
- The tables must hold the lead's waits apart from the waits between slices, with their reasons, and hold which orders the owner released.
- This ADR builds nothing. The role, the tool, the runs, the roster's `reason` and `sf release` are later work orders.

Left out on purpose: folding two orders into one, looking at requests that still wait for answers, priority between orders that have nothing in common, running steps of one order side by side, and a limit on parallel orders in place of the limit on workers.

## Alternatives considered

- **Ordering rules in code.** The owner asked for a role with judgment instead.
- **Let the curator order the queue.** It takes one request at a time and does not see the orders of the others.
- **Let the foreman order the queue.** It takes one work order at a time and decides who works on it next.
- **Let the lead read the repository.** It would judge better, but would spend tokens on every change of the queue, and the owner wants the ordering to be economical.
- **Order by importance.** The owner chose the cost of rework.
