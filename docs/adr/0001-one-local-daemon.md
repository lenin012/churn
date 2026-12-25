# 0001: One local daemon owns all factories and is the only writer

- Status: superseded by [0025](0025-no-daemon-tables-events-herdr-app.md)
- Date: 2026-12-25

## Context

The owner's complaint: "too many workspaces and too many terminals", too many steering commands, and permissions managed per session. pi-durable allows one writer process per storage and has no cross-process locking (README, "Storage"). Work must also continue while no window is open.

## Decision

One long-running daemon per machine owns every registered factory. It is the only process that writes orchestration state, starts workers, and merges. The `sf` CLI and the web app are clients of its local API.

One exception: `sf report`, which a worker runs to hand in a result, writes a file in the run's directory and does not need the daemon. A result is therefore not lost while the daemon is down.

The daemon takes an exclusive lock file at start. A second daemon must exit with an error that names the first one's pid.

## Consequences

- The owner has one place to give work, steer, and answer prompts, across all repositories.
- State has one writer, so no locking design is needed.
- If the daemon is down, live workers keep going, but nothing advances until it is back (ADR 0016).
- A bug in the daemon affects every factory at once.

## Alternatives considered

- **A CLI that does the work itself, with no daemon.** Nothing would react to a finished worker unless a terminal stayed open, which is the problem to remove.
- **One daemon per repository.** The owner would again have one place per repository, and the limit on concurrent workers could not be shared.
