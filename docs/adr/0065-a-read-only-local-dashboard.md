# 0065: A read-only local dashboard shows the floor

- Status: proposed
- Date: 2026-12-27

## Context

On 27 Dec the owner tried a herdr-app layout built around the line and turned it down: the herdr window stays for the driver, and the floor is watched on a local dashboard, read-only at first (roadmap item `floor-dashboard` in `docs/roadmap/roadmap.json`). [ADR 0025](0025-no-daemon-tables-events-herdr-app.md) rules out such a page.

This ADR changes only two things in ADR 0025: that herdr-app is the only interface, and that "There is no page for a browser or a phone".

## Decision

The owner starts `sf dashboard [--port <n>]`, which runs in the foreground until stopped. The default is `127.0.0.1:4173`.

- It must bind to loopback only, answer GET only, and require the exact `Host`.
- It has no actions, sign-in, CORS, stored state, provider probe, or schema upgrade.
- It serves files only from a project's `docs/` and `spikes/`, as inert text.
- Its routes and snapshot are private to its own pages. `sf … --json` stays the supported interface.

What stays: there is no daemon, and nothing depends on the dashboard running. The plain tables, the dispatcher, the driver, the CLI, and herdr-app stay. The owner acts through the driver or the CLI.

[ADR 0014](0014-local-web-app.md), a daemon's web app with a token and commands, stays superseded and is neither relied on nor revived. A token guarded writes, and there are none here.

## Consequences

The owner can watch every project's floor in a browser. The costs:

- Any local process of the user can read the page.
- A long-running dashboard must be restarted after `sf` changes the schema.
- It is a second view to keep in step with the roster.

## Alternatives considered

- **A terminal view of the line.** It runs in any terminal, but it is weighed again only once the dashboard is in use.
- **A herdr-app layout.** The owner tried it and turned it down on 27 Dec.
- **A static export.** It is out of date as soon as the floor moves, and something must write it again each time.
