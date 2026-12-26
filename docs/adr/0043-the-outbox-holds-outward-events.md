# 0043: The outbox holds the factory's outward events

- Status: accepted
- Date: 2026-12-26

## Context

A program that wants to know what the factory did can only poll `sf roster --json` and compare the answers. [0035](0035-one-long-lived-driver-per-project.md) names an outbox of outward events as its follow-up (d). This ADR supersedes nothing.

## Decision

The table `outbox (seq, name, data, at)` in `sf.sqlite` holds the outward events. `seq` orders them and is never reused.

An event must be written in the transaction of its state change, and only on a change. `state` is the state after the change.

| Name | Written when |
|---|---|
| `attempt.started` | an attempt is claimed |
| `attempt.ended` | an attempt ends; its `state` is the attempt's result |
| `order.blocked` | a work order becomes blocked |
| `order.reopened` | a blocked work order becomes open again |
| `order.merged` | a work order becomes merged |
| `request.asked` | a running request ends with questions |
| `request.drafted` | a running request ends with a draft |
| `request.failed` | a running request fails |

`sf outbox --json [--after <seq>]` reads them. It prints one line:

```json
{"events":[{"seq":2,"name":"attempt.started","at":"…","data":{"repo":"…","id":"…","state":"running","orderId":"…"}}],"cursor":2}
```

`events` are in `seq` order: all of them, or with `--after` only the later ones. `cursor` is the last printed `seq`; with no events it is the `--after` value, or 0 without it. `id` is the order, attempt or request id, and `orderId` is there only for attempts. An event must hold ids and states only: no title, reason, brief, report or reply.

## Consequences

- A reader resumes from its cursor. For a title or a reason it reads the roster or `sf curate list`.
- Nothing prunes the table, and one call prints everything after the cursor.
- Earlier changes are not filled in, so an attempt under way at the migration has an end without a start.
- An `sf` from before the migration refuses the database.
- Known gap: "waits for owner" has no event, because it has no stored state.

## Alternatives considered

- **Keep polling the roster.** It needs no table. It lost because each reader must keep the last answer and compare, and misses a change that is undone between two polls.
- **Reuse the `events` table.** It already records some of these changes. It lost because its rows start the foreman.
