---
name: durable-tasks
description: Rules for changing the pi-durable task in packages/engine. Use before editing any phase, signal, or document.
---
1. End every phase with a commit of a new state.
2. A phase can run again from its first line. Look up before you create.
3. Wait by sleeping on a signal key, never inside a phase. Use a new key for each wait.
4. If a stored shape changes, raise `version`, add `migrate`, and test it with an old record.
