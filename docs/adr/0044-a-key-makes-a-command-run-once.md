# 0044: A key makes a command run once

- Status: accepted
- Date: 2026-12-26

## Context

A caller that repeats an interrupted command does its work a second time. The driver spike ran `sf curate new` twice, and follow-up (a) of [ADR 0035](0035-one-long-lived-driver-per-project.md) asks for a key. This ADR supersedes nothing.

## Decision

A key is a string that the caller chooses and passes as `--key <key>`. `sf say`, `sf curate new` and `sf curate answer` take it. An empty key is refused. A key is scoped to its command and never expires.

The factory's database stores it in `command_keys (command, key, result, at)`, where `result` is what the first call printed. The lookup and the write are in the transaction of the work, and the lookup comes before every state check. So a call that is killed or refused leaves neither the work nor the key, and calls with one key that run at the same time do the work once.

A repeat prints the first call's line and starts nothing: no wake and no run. It is matched on command and key alone, and its other arguments are not compared. A refused call stores no key.

## Consequences

An interrupted command is safe to repeat. Without `--key`, nothing changes. The costs:

- Nothing prunes the keys.
- A key reused by mistake for different text silently returns the first result.
- If the first call was killed before it started its wake or run, a repeat does not start it. A killed curator run shows as failed and can be answered.
- A repeat must still name a readable file, and `sf curate new` must still find a factory with a curator.
- An `sf` from before the migration refuses the database.

## Alternatives considered

- Comparing the text of recent calls: an owner may mean to say the same thing twice.
- A key that expires: a caller cannot tell whether a late repeat will still be recognized.
- Storing the key after the work, in its own transaction: a kill between the two leaves the work without the key.
- Refusing a repeat whose arguments differ: the database would have to keep the arguments to compare them, and the caller chose the key to name one call.
