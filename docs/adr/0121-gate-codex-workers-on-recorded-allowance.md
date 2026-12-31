# 0121: Codex workers start according to the allowance that their sessions recorded

- Status: proposed
- Date: 2026-12-31
- Supersedes in part [0059](0059-admit-workers-by-subscription-allowance.md), for Codex workers only: the thresholds, the source and store of the readings, and the queued key.

## Context

[ADR 0118](0118-stage-codex-worker-rollout.md) holds new Codex workers at 95 % used and treats the meter as shared with pi. A Codex session file records the meter in its `token_count` entries ([spike report](../../spikes/codex-workers/REPORT.md)). No Codex rejection of the allowance has ever been observed.

## Decision

**Source.** A reading comes only from the session file bound to a Codex attempt, at its settlement or when `reconcile` settles its lost wrapper. No login is read or compared, and the provider is not asked. Readings are kept in `codex-meter.json`, above the project directories, by the account's name in the user config. Only the window, the share used, the length, the reset and the time of the observation are kept.

**Merge.** For each window the later observation wins. A window that the newest reading lacks stays until its reset has passed at that reading's time.

**Admission.**

| Level | When | New Codex workers |
|---|---|---|
| hold | a window whose reset is ahead is at 95 % or more, however old the reading | none, until the latest reset of those held |
| open | the primary window is there, and every stored window has its reset ahead and was observed in the last five minutes | as usual |
| slow | everything else: no reading, stale, incomplete or past a reset | one running task of the factory |

95 is a constant, since ADR 0118 fixes it, and there is no slow percentage. Five minutes is what ADR 0059 calls fresh. A queued start stores `["codex", account]`. Work installations have no verdict, as before.

**Shared meter.** pi's foreman, curator and lead are not gated, and the last 5 % is left to them.

**Rejection.** [ADR 0060](0060-allowance-ended-attempts-are-not-charged.md) is unchanged for Codex: an attempt that ends on a limit is charged, even with a structured error that names a reset, until a separately authorized live trial confirms an observable terminal record.

## Consequences

- A spent allowance holds new Codex workers without a login read or a probe.
- Codex workers of one project mostly run one at a time, because a reading comes only from a session that has ended. After a reset one starts, and it also waits for a running Claude worker of that project.
- `limit_id` is not kept, so two provider meters would be mixed.
- A changed login under the same account name keeps the old readings, and a hold lasts until its reset even if the provider frees allowance sooner.
- A wrapper that was killed during an owner's stop leaves no reading.
- The roster and the dashboard do not show a Codex hold.

## Alternatives considered

- **`account/rateLimits/read` before a start.** It reads the login and asks the provider, and needs a live trial.
- **`allowance.json`.** Its shape and window names are Claude's.
- **A threshold in the user config.** No setting was asked for.
- **Open without a reading.** An unknown meter could be spent, and ADR 0059 calls a missing reading slow.
