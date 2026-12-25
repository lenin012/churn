# 0013: Chat works without a model; the foreman is optional and cannot answer gates

- Status: superseded by [0025](0025-no-daemon-tables-events-herdr-app.md)
- Date: 2026-12-25

## Context

The owner wants "a chatroom like interface" to "steer, resume, or provide work". pi-durable conversations store entries, and a `write` submission adds an entry without calling a model. The daemon's own model calls go through pi-ai; a personal Claude subscription for them is unverified (`facts.md`).

## Decision

Each factory has a room, and each work item has a thread. Every action is a **command** with one definition, reached in three ways: a slash command, a button, or a CLI command. No command calls a model.

| Text typed in | Goes to |
|---|---|
| a thread | the item's current worker, as a steering message |
| the room, starting with `/` | the command |
| the room, otherwise | the foreman |

The **foreman** is a pi-durable agent on the room, using the foreman role's prompt and tools that create, list, and show work, steer, pause, resume, retry, and cancel. It needs an API key in user config. Without one, the room answers plain text with the list of commands.

The foreman has no tool to answer a gate or a permission prompt. It can only point to the button.

**Messages to workers are sent at most once.** The daemon records "sending", sends, then records "sent". If it crashes in between, the thread shows "delivery not confirmed", and the owner decides.

## Consequences

- The factory is fully usable with no model credential.
- An approval always comes from the owner's click or command, never from a model's reading of a sentence.

## Alternatives considered

- **Give the foreman an approve tool, as first proposed.** A misread sentence could merge code, and the gate would no longer be human.
- **Run the foreman as a Claude Code worker, on the subscription.** Possible later. It would tie the chat to a terminal and to its turn timing.
