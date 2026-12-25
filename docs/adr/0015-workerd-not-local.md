# 0015: workerd is not used on the local machine

- Status: accepted
- Date: 2026-12-25

## Context

The owner asked whether Cloudflare's workerd is useful. A factory must run `git`, `wt`, and `hc`. No source shows a Worker starting a local process, and disk access is only through a configured service. Durable Object storage on local disk is marked experimental.

pi-durable does have a Durable Object storage backend, `openDurableObjectSqliteStorage`.

## Decision

The local system does not use workerd. Nothing is built for it.

A remote control plane could use it later: one Durable Object holds the ledger and serves the chat, and each machine runs an agent that executes effects through hc and wt. Before that is worth an ADR, all of these must be true:

1. The owner needs to steer from a device that cannot reach this machine.
2. The engine's effects interface has run unchanged against a remote executor.
3. pi-durable's Durable Object backend passes the same crash tests as the SQLite one.
4. Someone has decided where code, briefs, and transcripts may be stored off this machine.

## Consequences

- One runtime to install and debug.
- `packages/engine` must reach hc, wt, and files only through its `Effects` interface. That keeps the later option open and is needed for testing anyway.

## Alternatives considered

- **workerd as the daemon, with a helper process for commands.** Two processes and a protocol between them, to gain nothing locally.
