# 0006: pi-durable holds all orchestration state; there are no tables of our own

- Status: superseded by [0025](0025-no-daemon-tables-events-herdr-app.md)
- Date: 2026-12-25

## Context

The owner chose pi-durable "as the data layer to orchestrate and track work". It offers durable tasks that park on signals, conversations, and typed documents. `runtime.commit((tx) => ...)` stores a task checkpoint, documents, and transcript entries in one atomic commit.

Tables of our own can live in the same SQLite file, but their writes cannot join a pi-durable commit, so a crash between the two would leave them disagreeing. A second connection to the file can also fail with `database is locked`. Both are findings of spike S1, which also showed that a parked task survives SIGKILL on Node 24 and that no model credential is needed.

## Decision

The daemon opens one Harness on one SQLite file with `openNodeSqliteStorage`. All orchestration state is in it:

| State | pi-durable object |
|---|---|
| Registered factories, worker slots | Session document `sf.daemon` |
| A factory: applied hash, item index | Conversation document `sf.factory` on its room |
| A work item: status, stage, runs, results | Conversation document `sf.item` on its thread |
| A work item's progress | One task `sf.work-item`, owned by the thread |
| Outside events | Signals `sf.run`, `sf.check`, `sf.gate`, `sf.control`, `sf.slot` |
| Chat | Entries in the room and threads |

Large things are files, and documents hold only their paths: definitions, briefs, check output, journals.

**Rules for the task.**

- A phase may run again from its top after a crash, so every effect in it must be "ensure", not "create".
- A phase does one effect, then commits the next checkpoint and the document change together.
- Every wait uses a new signal key. Waits on a run, a check, or a gate also listen for the next `sf.control` key.
- Signals carry ids and small values. `duplicate` and `closed` are final answers, not errors.
- Long work, such as an install or a check, runs in hc while the task is parked. A phase never waits for it.
- Any change to a stored shape raises the task's `version` and adds `migrate`.

## Consequences

- State the UI shows and state the task acts on cannot disagree.
- State can be read only through pi-durable, not with ad-hoc SQL.
- pi-durable stops a task after five crashes in the same state (`restartLimit`) and marks it `faulted`. The daemon shows such an item as blocked, and `/retry` creates a new task from the item document.
- pi-durable is experimental. Its use stays inside `packages/engine`.

## Alternatives considered

- **Our own `sf_*` tables as well.** Useful for reports, but they add the disagreement described above. Add them later as a rebuildable view if a query needs one.
- **Temporal, Restate, or DBOS.** Each adds a server or a database, and none brings chat.
