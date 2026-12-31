# 0118: Codex workers arrive in stages, and only the owner switches them on

- Status: proposed
- Date: 2026-12-31
- Supersedes in part [0022](0022-launch-sets-the-login-and-marks-the-worker.md): the variables that a launch removes from what it inherited. The later replacements are under [Partial replacements](#partial-replacements).

## Context

The owner wants Codex workers as a second harness. The [spike report](../../spikes/codex-workers/REPORT.md) found none of the five worker roles ready. A Codex role does not load today, no model prompt was sent, and the live trial was refused. It also found that a worker launch keeps an inherited `OPENAI_API_KEY` or `CODEX_API_KEY` unless the account drops it, which could move a worker from a subscription to paid API use.

The groundwork therefore ships before any Codex turn. This ADR keeps apart what ships now, the policy confirmed for later parts, the one trial that is permitted, and the boundary that a later adapter needs.

## Decision

### Ships now

**Worker scrub.** On an installation whose side is not `work` (personal or unsided), a worker launch must drop inherited `OPENAI_*` and `CODEX_*` variables before it applies the account's `env` and secrets. An account's own `CODEX_HOME` therefore still reaches the worker. The allowance probe of [ADR 0059](0059-admit-workers-by-subscription-allowance.md) uses the same launch environment, so it is scrubbed too.

**Check scrub.** The checks of those workers must lose the same names before `inheritEnv` applies, also when a check names one. Merge and full-run checks are unchanged, so a declared name can be absent at a station and present at a merge.

**Unchanged.** The owner's driver and work installations keep their environments.

**Launch records.** Each attempt records its configured launch settings. The column `attempts.harness` is reused. The new nullable columns are `launch_model`, `launch_effort` and `launch_account`, and `attempt.json` gains `model` and `effort`. They hold configured values, not what a provider resolved. `attempts.model` stays the model that usage reported. NULL means unset or not recorded, and nothing is backfilled. No account ID, credential or token is stored.

### Confirmed policy, not implemented

- Only the owner switches, for a whole project, and only future starts are affected. Nothing running is interrupted. There is no cross-harness resume, no automatic switch and no per-order choice.
- A role can switch only if the factory declares its alternate. The planner and the reviewer use `gpt-6.2-sol`; the implementer and the tester-fixer use `gpt-6.1-terra`. No luna or astra model is used. The spiker stays on Claude Code. pi is not a worker harness.
- Codex is personal only, with the installation account's login. There is no factory-only home and no account for each role. A work installation must refuse Codex until it has a gateway route.
- Before a Codex launch, the runtime must refuse if `AGENTS.md` or `.env` in the account's Codex home is a link that leads outside that home.
- New Codex workers are held at 95 % used. The meter is treated as shared, so the rest is left to pi's foreman, curator and lead.

### Permitted later trial, not run here

A live trial is allowed only after the `AGENTS.md` and `.env` links in the personal Codex home are replaced by files inside that home. It uses the personal subscription only, with US$0 of API credit, no API key or per-use route, and no work installation. It may refresh the stored login.

### Future boundary, not implemented

- A Codex worker runs as `codex exec --json`, with stdin closed and with `--cd` on every resume. Its session ID and transcript path are known only after the start.
- The boundary is a sandbox profile plus our `PreToolUse` hook, with the hook's exact trusted hash and `onFailure="block"`.
- Checks, deletion and setup need a route outside the sandbox.
- The evidence is offline, with `gpt-5.5`. No `gpt-6.2-sol` command has run.

### Partial replacements

Each takes effect only at the time in this table. Until then the earlier decision holds.

| ADR | What is replaced | When |
|---|---|---|
| [0022](0022-launch-sets-the-login-and-marks-the-worker.md) | the variables that a launch removes from what it inherited | now |
| [0019](0019-roles-render-to-isolated-launches.md) | the list of adapters, the session and the permissions | with the Codex adapter |
| [0063](0063-one-plan-and-warm-implementers-for-a-feature.md) | the harness and the session | with the Codex adapter |
| [0059](0059-admit-workers-by-subscription-allowance.md), [0060](0060-allowance-ended-attempts-are-not-charged.md) | allowance and rejection | with Codex allowance |
| [0071](0071-work-installations-use-the-model-gateway.md) | "other harnesses are unchanged" | with the work-side refusal |

Related additions: the launch columns add to [ADR 0064](0064-record-attempt-usage-for-timing.md) now, and the check scrub adds to [ADR 0095](0095-limit-check-environments-and-order-worktree-hooks.md) now. A Codex hook format will add to [ADR 0029](0029-workers-get-project-memory-through-hooks.md) later. ADR 0022's one account for all roles stays.

## Consequences

- An inherited OpenAI or Codex variable no longer reaches a worker or its checks outside a work installation.
- A check on the worker's side that needs `OPENAI_API_KEY` fails at the station.
- The scrub does not stop Codex from loading the `.env` of its home. A file inside the home is still loaded, and its `AGENTS.md` still reaches the model.
- The schema version rises, so a rollback needs its backup ([ADR 0082](0082-installations-run-owner-selected-releases.md)).

## Alternatives considered

- **`dropEnv` on each account.** It works today, but one forgotten line can cost money.
- **Automatic switching.** It would move work between subscriptions without the owner, on an allowance and a rejection that have never been observed for Codex.
