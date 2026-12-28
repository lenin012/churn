# 0075: A Pi owner console is a client of the factory

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It extends [0044](0044-a-key-makes-a-command-run-once.md) to Hand in. The owner has not accepted it.
- Changed in part by: [0079](0079-supervise-delegated-work.md) (proposed)
- Related: [0035](0035-one-long-lived-driver-per-project.md), [0046](0046-external-requests-wait-for-hand-in.md), [0047](0047-the-project-driver-runs-in-hc.md), [0068](0068-admit-repositories-by-installation-side.md), [0069](0069-project-homes-pin-declarations.md), [0071](0071-work-installations-use-the-model-gateway.md), [0072](0072-start-a-claude-code-driver-session.md)

## Context

The owner wants to see a project's factory and act on it from Pi. A Pi session can use a sign-in of the wrong side, its extension hooks mostly fail open, and a model in it can be led by the text that it reads. The Pi facts below are from the documents and code of pi 1.11.0.

## Decision

**`churn console` starts an interactive Pi client in a registered project's main checkout.** It is not the driver of 0035 and 0047, not the driver session of 0072, and not a worker. `start`, `stop` and `status` stay reserved. Admission, home approval, routing, package boundaries, role launches and ordinary Pi stay as they are. Nothing is installed in `~/.pi`.

**The console is bound at launch** to the canonical checkout, factory id, config and state directories, `churn` executable, side, account and route. After any of them changes, it must refuse actions and inference until it is reopened.

**The side gives the route.** `personal` uses `openai-codex` by OAuth only. `work` uses the account's gateway and its `piModels` only. Without a side the console only reads: no inference and no factory action. The refusal must hold for every provider that the session can select.

**It reads with `churn driver-floor --details`,** which never writes.

**It acts only with `curate new`, `curate answer` and `curate hand-in`.** They gain the opt-in guards `--repo` and `--if-current`, and `curate hand-in` gains `--key`. A guard must be compared in the transaction of the write.

**Storage.** Links from a request to its orders are kept in Churn's database, from now on only. Sessions, operation identities without their text, and the outbox cursor are kept in the state directory, outside the chat. All are namespaced by canonical checkout.

**There is no Pi Durable, supervisor, separate database, or assistant tool that changes the factory.** The console is not a sandbox.

## What Pi gives

Paths are in the `@earendil-works/pi-coding-agent` 1.11.0 package.

| Capability | Evidence |
|---|---|
| Command with a keyboard menu | `docs/extensions.md` "pi.registerCommand", "Dialogs", "Custom Components"; `examples/extensions/commands.ts` |
| Summary on open, no inference | `session_start` and `ctx.ui.setWidget` in `docs/extensions.md`; `examples/extensions/custom-header.ts` |
| Refusing a request before it is sent | `docs/extensions.md` "pi.registerProvider"; `docs/custom-provider.md`; `dist/core/model-runtime.js`; `dist/core/agent-session-services.js` |
| The same after resume or a model change | `dist/main.js` builds a new runtime for each session; `reload` in `dist/core/agent-session.js` keeps the providers |
| Background updates | `docs/extensions.md` "Long-lived resources and shutdown"; `setWidget` and `notify` start no turn and leave the editor alone |
| Storage outside the chat | Node built-ins in an extension (`docs/extensions.md` "Available Imports"). `pi.appendEntry` does not count: it writes into the session |
| Refusing a session switch | `session_before_switch` in `docs/extensions.md`; `dist/core/agent-session-runtime.js` |

## Gaps

- Request hooks fail open: an error is logged and the request goes on. They are never the gate.
- `model_select` does not fire when a session is restored.
- `pi.exec` gives a command no stdin (`dist/core/exec.js`), so text goes through a private file.
- A failed extension load exits only at startup, not when a session is replaced.
- A `models.json` model with another `api` bypasses a replaced provider (`dist/core/provider-composer.js`), so the console controls that file.

## Consequences

The owner can follow and steer a project from Pi, and a repeated or out-of-date action is refused or does nothing new. The costs:

- The gate rests on how pi loads providers, so a new pi needs it proved again.
- The stored links and the new options change the database and the command line. Requests from before have no link.
- The owner reopens the console after a change of anything it is bound to.
- This guards against mistakes and is not isolation: the session has the owner's rights.

## Alternatives considered

- **Grow the driver of 0047:** it needs a long-lived process and Pi Durable to do what a client does on open.
- **Use the Claude Code session of 0072:** it is not Pi, and on a personal side does not use the `openai-codex` route.
- **Install an extension in `~/.pi`:** it would change ordinary Pi, in every directory.
- **Gate with request hooks:** they fail open.
- **Keep the console's state with `pi.appendEntry`:** it is in the session, so it changes with the chat.
- **Give the assistant tools that act:** text that the model reads could then change the factory.
