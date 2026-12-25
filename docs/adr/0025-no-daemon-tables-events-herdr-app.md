# 0025: No daemon: plain tables, a dispatcher run by events, and herdr-app as the interface

- Status: accepted
- Date: 2026-12-25
- Supersedes: [0001](0001-one-local-daemon.md), [0002](0002-build-on-hc-wt-pi-durable.md), [0006](0006-pi-durable-is-the-ledger.md), [0013](0013-chat-commands-and-foreman.md), [0014](0014-local-web-app.md), [0016](0016-crash-recovery.md), [0017](0017-evals.md), [0018](0018-one-launch-per-message.md)

## Context

Ten packages and a daemon were built before one real worker ran. The owner then stepped back: this is personal software and must grow in small steps that are each used before the next. The owner wants three things first: agents that start with their instructions and settings ready, limits per task so a session's context stays small, and proofs the factory can rely on to sign off work. The owner does not want to watch agent sessions, does not want a process that polls, and does not want several machines sharing state.

Two facts made most of the first design unnecessary:

- hc already runs all the time and keeps every terminal, its labels, and its events.
- herdr-app, the desktop app on hc, draws its whole interface from files. A mod can run programs, read files, wake when a folder changes, open dialogs, and notify.

## Decision

**No long-lived process of ours.** hc is the only process that outlives a task. The daemon, its LaunchAgent, and the `sf` command the owner typed are removed.

**State is plain SQLite tables in one file**, for all repositories. pi-durable is removed: it resumes a long-running function after a crash, and nothing here runs that long. Every state change is one transaction.

**The units of work.**

| Thing | What it is | Made by | Ends when |
|---|---|---|---|
| work order | What the owner asks for: the goal and how to know it is done | The owner | Its tasks are done, its proofs hold for the head commit, and it is merged |
| task | One piece small enough for one session: a role, a brief, limits, required proofs | A plan task, or the factory's blueprint | Its proofs hold |
| attempt | One run of a task: one new session in one hc terminal | The dispatcher | The worker exits or a limit stops it |
| proof | A record the factory writes, never the worker: what ran, its result, and the commit it ran against | The wrapper that ran the attempt | Never; a proof for another commit does not count |

- The plan is the output of a work order's first task. That output is the task list.
- Every task belongs to a work order. A small work order has one task and no plan task.
- A worker never creates a task. A worker that finds the plan wrong reports it.
- A work order has one worktree, made by wt. Its tasks run one at a time. Work orders run in parallel.
- The factory's blueprint fixes the shape of the funnel. The planner only splits the implement stage into tasks.
- A proof is a command's exit code. A reviewer's verdict counts only where a factory lists it.
- No step waits for the owner unless a factory declares one. A worker never waits on a prompt: a denied action fails the attempt.

**The dispatcher is a function, not a process.** It runs when the owner submits a work order, when a worker exits, and when the owner asks from the interface. Each run first compares running attempts with hc's terminals and marks the dead ones, then starts what is due, then exits.

**The interface is a herdr-app layout and mods**, kept in this repository and installed into the app's home. They read the tables and call one small command. That command is for mods and wrappers; the owner does not type it.

**Kept from the first design:** `.factory/` in the Open Factory Spec (0004), checks decide before judgment (0007), roles render to isolated launches (0019), accounts per tree and the launch wrapper (0020, 0022), wt and the checked-commit merge rule (0023), and the rule that a unit of work pins the definition's hash (0024). The ids, labels, and commands in 0024 are replaced when the first slice lands.

## Consequences

- After a crash or reboot, nothing moves until the next event. A stuck task recovers when the owner opens the interface or another worker exits.
- The interface exists only where herdr-app runs. There is no page for a browser or a phone.
- herdr-app's mod API is young and can change. Each mod must stay small enough to rewrite.
- Chat with a foreman, benchmarks, and work from GitHub issues are not built. Issues need a poller or a webhook, which belongs to a separate on-call agent.
- `packages/engine`, `packages/daemon`, `packages/cli`, `packages/web`, and `e2e` are removed. `docs/plan/PLAN.md` describes the removed design and is kept only as history.
