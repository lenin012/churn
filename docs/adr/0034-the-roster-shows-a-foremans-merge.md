# 0034: The roster shows a foreman's merge from when it is asked for until it ends

- Status: superseded by [0039](0039-the-roster-shows-every-merge.md)
- Date: 2026-12-25
- Supersedes: nothing

## Context

When the foreman asks for an auto merge, the owner cannot see that it is coming, how long it has been, or whether it is waiting or running checks.

- Under `merge.policy: auto` ([ADR 0028](0028-a-merge-lands-the-proved-commit.md)), the wake starts the merge as a detached process and records nothing that the roster reads.
- Merges wait in line for each repository ([ADR 0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md)), and only `merge.log` says so.

## Decision

**The factory database has a table `foreman_merges`, with one row for each foreman's merge process.**

| Column | Holds |
|---|---|
| `pid` | The merge process. Primary key. |
| `order_id` | The work order. |
| `asked_at` | When the merge was asked for. |
| `doing` | `waiting` or `checking`. |

The wake writes the row when it starts the merge. The merge sets `checking` once it holds the repository's lock and the order's lock. It deletes the row when it ends, however it ends.

**Each work order in `sf roster --json` has `autoMerge`.** It is null, or `{ "askedAt": <ISO time>, "doing": "waiting" | "checking" }`. A row whose process is dead is not reported. An owner's merge writes no row, so its `autoMerge` is null.

**The roster mod shows "Waiting in line · N s" or "Running checks · N s", counting up from `askedAt`.** It shows no remaining or predicted time.

## Consequences

- The owner sees that an auto merge is coming, how long it has been, and whether it waits or runs.
- `askedAt` is when the wake starts the merge, after pi exits, not when the foreman calls the tool.
- `checking` covers everything after the locks: the rebase, reused passes, the fast-forward, and the clean-up. A work order can therefore be `merged` and still have `autoMerge` for a moment.
- A merge that died is still not started again.
- A killed merge leaves its row behind. If the system gives that pid to another process, the work order shows a merge that is not under way.

## Alternatives considered

- **Columns on `orders`.** A second foreman's merge of the same work order would overwrite the first one's time.
- **Read `merge.log`.** A log is not a record, and it cannot tell that the process died.
- **Show a predicted time.** The owner does not want one.
