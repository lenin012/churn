# 0035: One long-lived driver may run for each project

- Status: accepted
- Date: 2026-12-26
- Supersedes: two parts of [0025](0025-no-daemon-tables-events-herdr-app.md), and nothing else in it: "No long-lived process of ours." and "State is plain SQLite tables in one file, for all repositories." The rest of 0025 stands, so it stays accepted.
- Changed in part by: [0046](0046-external-requests-wait-for-hand-in.md), [0047](0047-the-project-driver-runs-in-hc.md) and [0059](0059-admit-workers-by-subscription-allowance.md) (proposed)

## Context

The owner has decided that one long-lived process of ours, the driver, may run for each project. ADR 0025 forbids any such process and keeps the state of all repositories in one file.

Two spikes tried the parts:

- **`spikes/pi-driver` (commit `3888361`)** drives `sf` from a pi-durable conversation. Its 12 tests pass.
  - A real request went through `sf curate` on both Haiku 5.5 and Sonnet 5.6.
  - A driver turn cost $0.0003 to $0.0004 on Haiku 5.5 and $0.0045 to $0.0079 on Sonnet 5.6.
  - The model misread the owner in four runs, before factory text was tagged and two prompt rules were added.
  - A model that repeats an interrupted call ran `sf curate new` twice.
- **`spikes/mcp-events` (commit `609cdd2`)** serves the factory's events through the MCP Events extension, from an outbox table with cursors. Its 7 tests pass. A Claude Code session started a turn 20 seconds after an `order.blocked` event.

## Decision

1. **A driver may run as a long-lived process, one per project.** It is a pi-durable conversation. Later it may also watch for issues, and run sanitizers on text that comes from outside.
2. **Each project has its own state.** The factory's records and the driver's durable database both live in that project's state directory. Two projects share nothing in state.
3. **The driver is not the records.** It stores its conversation and what it last saw. The factory's tables stay the source of truth for work orders, tasks, attempts and proofs.
4. **Its job is intake and driving the factory.** It takes the owner's words, hands requests to the curator through `sf`, and wakes work that is stuck. The factory floor (curator, foreman, workers) does the heavy lifting.
5. **It relays, and does not decide.** It must show the curator's questions and drafts to the owner word for word. It must not answer for the owner, and must not merge. Automatic approvals come later, when the owner trusts the system.
6. **The factory floor works without the driver.** Every `sf` command must keep working when no driver runs.
7. **Its model is configurable per project**, between `anthropic/claude-sonnet-5-6` and `anthropic/claude-haiku-5-5`.
8. **Factory text and the owner's words are kept apart** in what the model sees. An owner's answer to a question, and the owner's "Hand in", must go to `sf` without a model in between.

ADR 0025 also says "pi-durable is removed". That no longer holds for the driver; the factory's tables stay plain SQLite.

## Consequences

- The owner has one place per project to hand in work and hear back, and stuck work is woken while the driver runs. The cost is a process to keep alive, a second database in each state directory, and a model call for each turn.
- What spans one state directory today then holds per project: the unique slug of [0027](0027-intake-wakes-and-the-foremans-three-tools.md) and the worker queue of [0031](0031-a-work-order-waits-for-a-free-worker.md).
- The spike does not meet decision 8 yet: there, answers and "Hand in" pass through the model's tools.

This ADR builds nothing. The work below follows from it, and each item is a later work order with its own change:

- (a) `sf` needs a key on `curate new`, `curate answer` and `say`, so that a repeated call finds the first.
- (b) `~/.local/state/software-factories/bin/sf` sets `SF_STATE_DIR` itself. A state directory per project needs a change to that shim and a move of the existing records.
- (c) `sf wake` must return at once.
- (d) The driver polls `sf roster --json` every 15 seconds. An outbox of the factory's outward events, written with each state change, replaces the poll and also serves MCP Events.
- (e) A request that did not come from the owner must wait for "Hand in", even when its draft has no assumptions.
- (f) Something must keep the driver running. The options are below, and this ADR chooses none:
  - a terminal under hc started with `--keep`, which hc restores after a signal death or a reboot;
  - a launchd LaunchAgent with `KeepAlive`;
  - no long process: `sf` starts a short driver on each event, and the sweep's idle check runs from wakes.

  Each option needs the single-writer lock that the spike has: one driver per state directory.

## Alternatives considered

- **Keep ADR 0025 as it is.** With no process of ours, the owner has no driver to take in work and wake what is stuck. It lost because the owner has decided that such a process may run.
- **One driver for all projects.** It would be one process to keep alive. It lost because two projects are to share nothing in state.
- **Keep the factory's records in the driver's durable database.** It would be one store instead of two. It lost because the floor and every `sf` command must work when no driver runs.
