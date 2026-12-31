# 0059: Claude workers start according to the subscription's allowance

- Status: proposed
- Date: 2026-12-26
- Superseded in part by [0121](0121-gate-codex-workers-on-recorded-allowance.md) (proposed)

## Context

All Claude workers on a login spend one allowance, and nothing recognizes that it is running out. The [usage allowance spike](../../spikes/usage-allowance/REPORT.md) read the session, weekly and one-model weekly windows with `claude -p /usage`, with no model turn. The owner decided on slow at 80 % and hold at 95 %, in the user config, and that a missing reading means slow; Codex readings, deferring the foreman, curator and lead, and a timed resume are left for later ([roadmap](../roadmap/roadmap.json), `usage-allowance`).

## Decision

**The thresholds are the owner's.** `allowance.claude.slowPercent` and `allowance.claude.holdPercent` are percentages used, in the user config and never in `.factory/`. They default to 80 and 95, each lies in [0, 100], and after the defaults `slowPercent` must be below `holdPercent`. A later provider goes beside `claude`.

**The worst applicable window decides.** A window scoped to one model applies only to workers of that model.

| Level | When | New worker starts |
|---|---|---|
| open | below `slowPercent` | as today |
| slow | from `slowPercent` | one running worker per project |
| hold | from `holdPercent` | none; running attempts continue |

No share is reserved for the owner's interactive use. A missing, failed or stale reading is slow, except during the hold of [0060](0060-allowance-ended-attempts-are-not-charged.md). A reading is fresh for five minutes, and the provider is asked at most once a minute.

**The factory reads the allowance itself.** It runs `claude -p /usage` without `sf launch`, only after checking that the account is authorized for the repository, and with the same login environment as a launch ([0022](0022-launch-sets-the-login-and-marks-the-worker.md)).

**`allowance.json`, above the project directories, is shared by all projects.** It is the only state they share, and holds no token, account ID or raw output. Worker counts stay per project.

**Starts.** The foreman's and the queue's starts are queued. A direct `sf start` is refused at hold, and at slow while a worker runs: it gives the reason, and the reset time when known, creates no attempt or terminal, and the caller retries.

**A queued start stores an allowance key**, `["claude", account, model]` as JSON, as its last claim resolved it. It may be missing or stale, so dispatch judges each queued start by the role of its task as the factory has it then, not by the key.

**The queue is first in, first out among the eligible.** The oldest queued start that the allowance and the free workers allow goes first, so a newer one of another model passes an older one that is held, or that slow keeps out while a worker runs. An order that waits for a dependency or is held is not eligible.

**The claim is checked again before launch.** The claim judges the verdict inside its own transaction. A queued start reads the allowance again after that, and before it makes a terminal it rechecks in one transaction: a refusal puts the start back into its event and its old place, and spends no attempt. A claim whose starter ended before it made a terminal is put back the same way by reconcile.

**Wakes and reconcile fill the queue.** The end of an attempt, a wake, `sf reconcile`, `sf roster` and `sf start` each start what is eligible, also when nothing is running.

**Resume** happens at the next applicable command after the reset, if a fresh reading allows it. No process sleeps until then, so [0025](0025-no-daemon-tables-events-herdr-app.md) gets no new exception. The foreman, curator and lead are not deferred, and Codex is not read.

**The roster** keeps the owner's `hold` ([0056](0056-owner-holds-and-uncounted-stops.md)) and adds `allowanceHold`, whose `until` is a time, not an order. Both can apply. An allowance hold never sets `ownerAction` to `release`.

This changes [0031](0031-a-work-order-waits-for-a-free-worker.md): a start can wait while no attempt runs, and a newer start can pass an older one. It changes [0035](0035-one-long-lived-driver-per-project.md): projects share `allowance.json`, and nothing else.

## Consequences

- The floor slows and stops before the subscription runs out.
- Held work waits for a command, even after its reset.
- Running attempts spend past the threshold and can use up the rest.
- The count is per project, so two slow projects can each run one worker.
- The shape of the `/usage` report is experimental. If it changes, every reading fails and the floor stays slow.

## Alternatives considered

- **A timer that resumes at the reset.** It restarts work with no command. It lost because it is a sleeping process of ours; it is left for later.
- **One worker count for the whole machine.** It would hold slow to one worker in all. It lost because projects would share their counts, not only a reading.
- **A missing reading means hold.** It is safer for the allowance. It lost because a broken reader would stop the factory.
- **Queue a direct `sf start`.** The caller would not retry. It lost because a queued start belongs to an event, and a direct start has none.
