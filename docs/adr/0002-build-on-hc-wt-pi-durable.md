# 0002: Build on hc, wt, and pi-durable, not on OpenRig or Warp

- Status: superseded by [0025](0025-no-daemon-tables-events-herdr-app.md)
- Date: 2026-12-25

## Context

The owner asked for a system that uses hc, wt, and pi-durable, and pointed to OpenRig and Warp as prior art. Workers must use the owner's own subscriptions or API keys.

| Need | OpenRig 0.7.32 | Warp Factories | This system |
|---|---|---|---|
| Declared team | RigSpec YAML | Open Factory Spec | Open Factory Spec |
| Personal subscription for workers | yes | no, for cloud workers | yes |
| Declared checks (test, build) | not found | not in the spec's fields | yes, in `x-sf` |
| Makes worktrees | not found | cloud sandboxes | yes, through wt |
| Runs on hc and pi-durable | no: tmux and its own queue | no | yes |
| Chat in a browser | its React UI is in maintenance mode | hosted | yes |

Source: `.hc-reports/facts.md`, sections "OpenRig" and "Warp".

## Decision

Build this system on hc, wt, and pi-durable. Take the file format from Warp's spec (ADR 0004). Borrow these ideas:

- From OpenRig: a stub agent, so orchestration is tested without a model; restore results that say what happened to each session.
- From Warp: notification kinds complete, request, and error; deny rules win over allow rules; secrets by reference.

## Consequences

- The system does only what this owner needs, so it stays small.
- We own the recovery logic, the UI, and the agent adapters that OpenRig already has.
- hc, wt, and pi-durable are young. Each sits behind one package, so a breaking change lands in one place.

## Alternatives considered

- **Adopt OpenRig.** It brings about 87 commands, tmux, and its own queue and daemon. It would replace hc and pi-durable, which the owner chose, and checks and worktrees would still have to be built.
- **Adopt Warp Factories.** Its cloud workers cannot use a personal Claude.ai or Codex sign-in.
- **Run OpenRig beside this system.** Two daemons would each believe they own the agents.
