# 0008: hc starts every worker and check, without `--keep`

- Status: superseded by [0018](0018-one-launch-per-message.md)
- Date: 2026-12-25

## Context

The owner wants workers that can be watched and taken over, and that outlive the daemon. hc gives persistent terminals, reports `idle | working | done | blocked | error` from the program itself, and exposes JSON-RPC over `hc connect`.

Spike S2 proved that Node can drive hc and that terminals outlive a killed starter. Three facts shape how it is used:

- Only the `terminal.run` API method accepts `env`. The CLI has no such flag.
- A finished terminal does not reserve its name, and a name can belong to someone else's terminal on the same core.
- `--keep` revives a lost terminal with the program's own resume command, or with a shell. That command is outside our control, so we cannot rely on it to carry our settings file, MCP config, and permission flags.

## Decision

The daemon starts every worker and check through `terminal.run` on an `hc connect` child process. A second `hc connect` child carries `events.subscribe`, because in plain mode a subscribed connection carries only notifications.

Every terminal starts with `no_parent`, `outlive_parent`, `no_notify`, a name, and labels (ADR 0005). After that, the daemon uses only the terminal's address. It starts **without** `keep`. If a worker's terminal is lost, the daemon starts it again with the full rendered command line and the agent's resume flag.

Workers are interactive sessions, never print mode. The first message is passed as an argument and says only which brief file to read, so it cannot be dropped by a booting agent.

**A turn has ended** when the status is `idle` or `done` and `turn` is higher than when the message was sent. That alone does not mean the work is finished; the reported result does (ADR 0007). **A check has ended** at the `finished` event, and only exit code 0 passes. The daemon never infers status from screen text.

## Consequences

- `hc attach <name>` works for every worker.
- After a crash of hc, a worker waits for the daemon instead of coming back by itself. In exchange, it never comes back with looser permissions.
- A lost `hc connect` child is normal: the daemon starts a new one and compares the fresh snapshot with its state.

## Alternatives considered

- **`--keep`, as first proposed.** Two owners of recovery, and a possible restart without the declared permissions.
- **One `hc` CLI call per action.** It cannot pass `env`, and its list output has no labels (S2).
- **Child processes of the daemon.** They would die with it and could not be attached to.
