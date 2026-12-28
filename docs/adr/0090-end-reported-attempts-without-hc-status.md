# 0090: A reported agent without an hc status is ended after 60 quiet seconds

- Status: proposed
- Date: 2026-12-28

## Context

The attempt wrapper learned that an agent had stopped only from hc's status. On 2026-12-28 a tester-fixer reported `OUTCOME: done`, hc showed its terminal with turn 0 and no status, and the wrapper kept waiting. Left alone, it would have ended at the 120-minute limit as `over_minutes`. The owner had the idle session ended with SIGTERM after 13 minutes, and the wrapper then recorded the report from the transcript. Why hc gave no status is not known; the session was a resumed one. (`docs/plan/BACKLOG.md`)

## Decision

The wrapper ends a live agent when hc shows its terminal without a status and the current attempt's transcript has rested on a valid final report for 60 seconds.

- Only bytes after the attempt's transcript offset count ([ADR 0063](0063-one-plan-and-warm-implementers-for-a-feature.md)). How a report is read does not change.
- A report must be the last work in the transcript. Any later `assistant` or `user` entry, one of a sidechain too, makes the old report ineligible. Metadata such as `turn_duration` is not work, but it restarts the 60 seconds.
- New transcript bytes or any status cancel a pending stop. After a status, only bytes written later can start another one.
- Before the stop, the wrapper reads the transcript again. The agent must still be alive, hc must have shown no status since, and the transcript must be the size it was when the 60 seconds began and still end on the report. An incomplete or unreadable transcript stops nothing.
- The stop is the ordinary shutdown of the process group, and the attempt is settled as after any exit.
- No deadline moves. A stop that has begun before the deadline is not `over_minutes`.

`attempt-result.json` has `endReason: "transcript_quiet"` for such an ending, and the nullable column `attempts.end_reason` holds the same. Both are apart from the result and the outcome. Every other ending omits the field and leaves the column NULL, and so does an ending that the allowance settles. Older rows stay NULL: nothing is backfilled, and the production report counts nothing new.

An owner's stop still wins ([ADR 0056](0056-owner-holds-and-uncounted-stops.md)). [ADR 0046](0046-external-requests-wait-for-hand-in.md) is unaffected.

## Consequences

- A finished worker no longer waits out its time limit for lack of a status.
- Sixty seconds gives further work more time to show up than the five-second grace after an hc status, but it cannot tell a finished worker from one that goes on silently for longer.
- A report written less than 60 seconds before the deadline does not get the full interval, and the attempt ends `over_minutes`.
- Not covered: a terminal that hc has never shown, an agent whose status hc shows but never shows at work, and one whose status goes away with nothing written after it.
- The schema version rises, so a rollback needs its backup ([ADR 0082](0082-installations-run-owner-selected-releases.md)).

## Alternatives considered

- **Stop at once on a report.** A report can be followed by more work, such as a tool call.
- **Use the five-second grace.** With no status, only the transcript can show that work went on, and five seconds leaves little time for that.
- **Treat a missing status as done.** An agent has none before its first turn either, so this would end agents that have reported nothing.
- **Keep waiting for the limit.** It holds a worker for up to the whole limit and records finished work as `over_minutes`.
