# 0039: The roster shows every merge, and a second one is refused

- Status: accepted
- Date: 2026-12-26
- Supersedes: [0034](0034-the-roster-shows-a-foremans-merge.md). It adds a refusal to those of [0028](0028-a-merge-lands-the-proved-commit.md) and [0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md).

## Context

Only the foreman's merge was recorded (ADR 0034). After the owner's merge was asked for, a reopened roster offered Merge again, and a second `sf merge` started a second process that waited and then did nothing. Restarting a merge that died in line also needs to know who asked.

## Decision

**The factory database has a table `merges`, with one row for each work order's latest merge.**

| Column | Holds |
|---|---|
| `order_id` | The work order. Primary key. |
| `pid` | The merge process. |
| `asked_at` | When the merge was asked for. |
| `doing` | `waiting` or `checking`. |
| `asked_by` | `owner` or `foreman`. |

The row is stored in the transaction that starts the process, so the merge cannot run before the row exists. The merge sets `checking` once it holds the repository's lock and the order's lock, and deletes the row when it ends. A killed merge leaves its row, and the order's next merge replaces it.

**Each work order in `sf roster --json` has `merge`, which replaces `autoMerge`.** It is null, or `{ "askedAt": <ISO time>, "doing": "waiting" | "checking", "by": "owner" | "foreman" }`. A dead process is not reported.

**`mergeable` is false while a merge is under way.** It is true again if that process dies and the order can still be merged.

**A second merge is refused, whoever asked for the first.** `sf merge` exits non-zero and says that a merge is already under way. The foreman's `merge` tool and the wake refuse too. A merged order whose killed merge left its branch can still be finished with `sf merge`.

**The roster mod counts up from `askedAt`** and shows no remaining or predicted time.

## Consequences

- The owner sees every merge, and asking twice starts one process.
- `autoMerge` stays, for the foreman's merge only, until the herdr-app mods read `merge`.
- `checking` includes the clean-up, so an order can be `merged` and still have `merge` for a moment.
- A merge that died is still not started again.
- If the system reuses a killed merge's pid, the order shows a merge that is not under way, and `sf merge` is refused until that process ends.
- The table `foreman_merges` stays unread, because a merge started by the earlier code may still write to it.

## Alternatives considered

- **Let the second process wait and do nothing, as before.** The owner is not told that the command changed nothing.
- **Keep `mergeable` true and leave it to the mods to hide the button.** Each reader would repeat the rule, and `sf merge` would still refuse.
- **Have the merge write its own row.** After `sf merge` exits and before the row is written, a second merge would be accepted.
