# 0014: The interface is a web app on 127.0.0.1 with a token

- Status: superseded by [0025](0025-no-daemon-tables-events-herdr-app.md)
- Date: 2026-12-25

## Context

The owner asked for "a desktop app or a webapp". The API behind it can start agents and merge code. Any web page open in the owner's browser can send requests to a local port.

## Decision

The daemon serves a web app and its API on `127.0.0.1:7411`. Changes go over HTTP `POST /api/commands`; live updates come over one WebSocket.

- The daemon creates a random token in the state directory with mode 0600. Every API request and WebSocket needs it.
- `sf ui` opens a one-time link that sets it as an `HttpOnly`, `SameSite=Strict` cookie.
- The daemon rejects a request whose `Host` is not its own address or whose `Origin`, if present, is not its own.
- Commands carry a client-made id. The daemon runs each id once.

The app shows the list of work needing the owner, the room, and for each item its thread, timeline, checks, diff, and worker direction, with the `hc attach` command to copy.

## Consequences

- One place answers every prompt from every factory.
- It works only on this machine. Remote access is through the owner's own tunnel until ADR 0015's conditions hold.
- The token stops web pages, not local processes of the same user. A worker that broke its deny rules could read it.

## Alternatives considered

- **A desktop app now.** Packaging and signing work, and the same screens. A wrapper can load this app later.
- **A terminal UI.** It would add one more terminal.
- **No token, since it is local.** Any web page could then try to give the factory work.
