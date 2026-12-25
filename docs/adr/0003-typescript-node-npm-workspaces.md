# 0003: TypeScript on Node 24 with npm workspaces

- Status: accepted
- Date: 2026-12-25

## Context

pi-durable is a TypeScript library that needs Node 22.19 or later. The owner's policy-factory already runs it on Node 24 with `tsc`, `tsx`, and `node --test`. Bun is not mentioned as supported by pi-durable.

## Decision

TypeScript, ESM, Node 24 (`.nvmrc` holds `24.20.0`), npm workspaces. `tsc --noEmit` checks types. Tests run with `node --test` through `tsx`. Packages export their `.ts` source, and only the web app has a build step.

Runtime dependencies, all pinned to exact versions:

| Package | Reason |
|---|---|
| `@earendil-works/pi-durable` 1.11.0 | The ledger (ADR 0006). |
| `@earendil-works/pi-ai`, `chord`, `pi-schema` 1.11.0 | Required by pi-durable: models, context, signal schemas. |
| `yaml` | Parses YAML and reports duplicate keys, which the spec requires us to reject. |
| `ajv` | Validates JSON Schema 2020-12, the dialect of the spec's schemas. |
| `ws` | Node has a WebSocket client but no server. |
| `preact` | Renders the web app. `vite` builds it (development only). |

HTTP uses `node:http`. The CLI parses arguments with `node:util` `parseArgs`.

## Consequences

- No compile step between an edit and a daemon restart.
- pi-durable changes its API in most releases, so an upgrade is planned work with its own check, never a side effect of `npm install`.

## Alternatives considered

- **Bun.** One tool instead of three, but pi-durable's SQLite opener is documented for Node.
- **Rust or Go for the daemon.** pi-durable would be unusable.
- **An HTTP framework.** The API has about ten routes.
