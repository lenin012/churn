# 0072: `churn driver` starts the owner's Claude Code session in a project

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It follows [0022](0022-launch-sets-the-login-and-marks-the-worker.md), [0037](0037-a-lead-orders-the-queue.md), [0038](0038-a-new-order-waits-for-the-leads-run.md), [0048](0048-named-tests-at-the-station-full-checks-at-merge.md), [0051](0051-an-implementer-runs-only-the-typecheck.md), [0063](0063-one-plan-and-warm-implementers-for-a-feature.md), [0068](0068-admit-repositories-by-installation-side.md), [0069](0069-project-homes-pin-declarations.md), [0070](0070-home-approval-and-landing-proofs.md) and [0071](0071-work-installations-use-the-model-gateway.md).
- Related: [0035](0035-one-long-lived-driver-per-project.md), [0047](0047-the-project-driver-runs-in-hc.md)

## Context

The owner steers a project from a Claude Code session that they start by hand. That session gets no account, no routing check and no knowledge of the factory, so on a work installation it can use a personal subscription.

## Decision

**`churn driver` replaces itself with an interactive Claude Code session in the main checkout.** This session is neither the driver of 0035 and 0047 nor a worker. The names `start`, `stop` and `status` that 0047 gives the driver stay reserved.

**The repository must be registered, also on an installation without a side.** The account comes from the approved home commit, and the routing check is that of 0071.

**The environment is built in this order:**

1. The inherited environment, without `ANTHROPIC_*`, `CLAUDE*` and the names in the account's `dropEnv`.
2. The account's `env`.
3. `driver.env` of the user config.
4. The account's `secretEnv`.

The driver keeps `GH_TOKEN` and `SSH_AUTH_SOCK`. `dropEnv` also applies to workers and to the checks that they ask for.

**Churn owns the model, the appended prompt, the settings argument and the SessionStart hook.** The owner's allowed `driver.settings` are merged into them. Arguments that would override Churn's are refused, and the rest are forwarded.

**`churn driver-floor` only reads.** No repository file and no Claude settings file is written.

## Consequences

- One command gives a session with the project's account and the factory's instructions.
- The list of refused settings keys and variable names can lag behind Claude Code.
- On a work installation the owner's own Claude settings files still load. Churn pins the gateway address above them, but it does not search them for an `apiKeyHelper` or a `CLAUDE_CODE_USE_*`.
- The floor that the session shows is what was recorded, and is not reconciled.
- This guards against mistakes. It is not OS-level isolation.

## Alternatives considered

- **Install a skill by hand:** nothing sets the account or checks the route, and each project needs the step.
- **Write a `CLAUDE.md` or repository settings:** it changes the code repository, and workers would read it too.
- **Use `churn roster` in the hook:** it reconciles, so starting a session would change the factory's state.
- **Let Claude resolve conflicting arguments:** which one wins is not Churn's to decide, and may change with a release.
