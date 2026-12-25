# 0016: launchd restarts the daemon, and the daemon reconciles before it acts

- Status: superseded by [0025](0025-no-daemon-tables-events-herdr-app.md)
- Date: 2026-12-25

## Context

The owner asked how a factory "survives restarts and crashes". Workers live in hc and outlive the daemon, so events can happen while no one listens. hc's `events.subscribe` starts with a full snapshot. pi-durable resumes parked tasks from storage and keeps signals that arrive early.

## Decision

`sf daemon install` writes a LaunchAgent with `KeepAlive` and an explicit `PATH`, because launchd does not load the shell profile. `sf daemon install --print` shows it without writing.

At start the daemon does this, in order:

1. Take the lock. Open storage and the Harness.
2. Subscribe to hc events and take the snapshot, finished terminals included.
3. For each live work item, compare what its document expects with the terminals, `result.json` files, and worktrees that exist. Note what was missed.
4. Call `harness.resume()`, then send the missed signals. (`signal()` also starts scheduling, so step 3 must be finished first.)
5. Accept API requests.

| Expected | Found | Action |
|---|---|---|
| run in progress | terminal live, working | adopt it |
| run in progress | turn over, result present | signal the result |
| run in progress | terminal lost, no result | resume the agent session in a new terminal |
| check in progress | finished | signal the exit code |
| check in progress | missing | run the check again |
| merge in progress | target already holds the work | record it and continue |
| nothing | terminal labelled `sf.*` for a closed item | report it; do not kill it |

While running, the same comparison runs every 60 seconds and after each hc reconnect, so a missed event delays work but does not lose it.

## Consequences

- Killing the daemon at any point is safe, and the tests do exactly that.
- A run can be delivered to twice only if both hc and the session transcript give no answer; the item then blocks and asks.
- pi-durable's SQLite mode can lose the last commits on power loss, though not on a process crash. The comparison then finds terminals or commits the ledger does not know, and adopts them by label.
- After a machine reboot, workers start again only once the owner logs in.

## Alternatives considered

- **Trust the event stream alone.** One missed event would leave an item waiting forever.
- **hc `doc.set` as shared state.** A second store to keep in step with pi-durable.
