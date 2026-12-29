# 0108: A Claude Code worker's launch sets and records its role's cache lifetime

- Status: proposed
- Date: 2026-12-29
- Supersedes: [0107](0107-share-claude-code-worker-cache-lifetime.md)

## Context

ADR 0107 wrote a role's lifetime to two settings only, and set no environment variable. Claude Code ranks its cache variables above those settings, so an account's `env` or a secret could override the role. Nothing recorded which lifetime an attempt had asked for, so its cache writes could not be compared with it.

## Decision

A role's effective `x-churn.promptCacheTtl` is the one source of a Claude Code worker's cache lifetime.

A launch writes it to both `promptCacheTtl` and `subagentPromptCacheTtl` in the launch's `settings.json`. It also sets the worker's environment after account values, secrets and gateway values. It deletes `FORCE_PROMPT_CACHING_5M`, `CLAUDE_CODE_PROMPT_CACHE_TTL`, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` and `ENABLE_PROMPT_CACHING_1H`, and then:

- for `5m`, sets `FORCE_PROMPT_CACHING_5M=1` only;
- for `1h`, sets the two `CLAUDE_CODE_*PROMPT_CACHE_TTL` variables to `1h` only;
- where the role has none, sets nothing.

The driver session, `churn launch`, the allowance probe, checks and other harnesses keep their environments.

The lifetime that a launch asked for is recorded for each attempt, in `attempt.json` and in the nullable column `attempts.prompt_cache_ttl`. NULL means unset or not recorded. Nothing is backfilled.

These rules of ADR 0102, which ADR 0107 kept, stay:

- The values are `5m` and `1h`. `workerDefaults` may set one, and a role's own value wins.
- Where neither sets it, the launch's settings and the role's hash do not change.
- A role on another harness does not inherit the default, and gets no warning for it. If it declares the key itself, loading warns and the value has no effect.
- This repository's factory sets the `5m` default, and `1h` for the tester-fixer and the integration worker.
- An older runtime refuses the key, so the selected release must support it before the owner merges a change that sets it.

## Documentation check

Checked on 2026-12-29 against `code.claude.com/docs/en/prompt-caching`, `/env-vars` and `/settings-reference`. The first match wins:

1. `FORCE_PROMPT_CACHING_5M=1`, which covers all requests
2. the variable for that kind of request: `CLAUDE_CODE_PROMPT_CACHE_TTL` for the main conversation, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` for everything else
3. the matching setting
4. a subagent's own `cacheTtl` frontmatter (v2.1.248 or later)
5. `ENABLE_PROMPT_CACHING_1H=1`
6. the default

Both settings and both `CLAUDE_CODE_*` variables need v2.1.242 or later. No minimum is documented for the other two. The `CLAUDE_CODE_PROMPT_CACHE_TTL` row of `/env-vars` and the detail sections of `/settings-reference` were seen only as summaries; `/prompt-caching` confirms the names and the order.

A fifth variable, `ENABLE_PROMPT_CACHING_1H_BEDROCK`, exists but is deprecated, and `/prompt-caching` leaves it out of the order. The launch leaves it alone. On a subscription, some helper requests get one hour by default under server control; the documentation does not list which.

## Consequences

- An account or a secret can no longer override a worker's lifetime, also for a role without one.
- Managed settings may still interfere.
- The lifetime is a request, not proof. Only the recorded usage shows what lifetime was billed.
- Older attempts stay NULL.
- The schema version rises, so a rollback needs its backup (ADR 0082).

## Alternatives considered

- Settings only, as in ADR 0107: variables rank above them.
- Inferring an attempt's lifetime from today's definition or from prices: the definition may have changed since, and a price does not show what was asked for.
