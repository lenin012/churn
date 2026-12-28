# 0079: A one-shot run supervises delegated work

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It changes [0075](0075-a-pi-owner-console-is-a-client.md) and [0077](0077-the-owner-console-reviews-exact-patches.md) only as said below.
- Related: [0025](0025-no-daemon-tables-events-herdr-app.md), [0035](0035-one-long-lived-driver-per-project.md), [0044](0044-a-key-makes-a-command-run-once.md), [0078](0078-delegated-factory-authority.md), [0080](0080-bound-delegated-spending.md)

## Context

Work under a [grant](0078-delegated-factory-authority.md) must go on while no console is open. [0025](0025-no-daemon-tables-events-herdr-app.md) allows no daemon, and Churn already moves work with detached runs such as `wake-run`, `curate-run` and `merge-run`.

## Decision

**State is derived from request and order snapshots.** The outbox only says that something changed.

**The cursor, the state and the pending intent are stored in one transaction.**

**One detached, one-shot `supervise-run` for each project does the work, under a lock.** It is started from `reconcile`, and from the ends of `wake-run`, `curate-run`, `merge-run` and `attempt`. There is no service, no console polling, and no model call to classify.

**Changes to 0075 and 0077:**

- Outside Read-only, the owner console's assistant has one structured tool more than the fixed list of 0077. It cannot issue, change or confirm a grant.
- Supervision state is kept in the project's own database.

## Consequences

Delegated work moves on after the console closes, and a killed run loses nothing that a later run cannot read again. The costs:

- No process sleeps for a deadline, so a due one waits for the next Churn process.
- A change that no listed command makes is seen only at the next run.
- What the assistant reads can lead it to use the new tool, so the grant's checks are what limit it.
- The new state changes the database, and an older `churn` refuses it.

## Alternatives considered

- **A long-lived supervisor.** It would keep deadlines, but is another process to keep alive.
- **Poll from the console.** Work would stop when the console closes.
- **Ask a model what changed.** It costs money at every step, and the snapshots already say it.
- **Act from the outbox rows alone.** A missed or repeated row would leave the state wrong.
