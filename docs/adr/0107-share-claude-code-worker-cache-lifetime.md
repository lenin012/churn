# 0107: A role's prompt cache lifetime covers the whole Claude Code session

- Status: superseded by 0108
- Date: 2026-12-29
- Supersedes: [0102](0102-role-prompt-cache-lifetime.md)
- Superseded by: [0108](0108-set-worker-cache-lifetime-at-launch.md) (proposed)

## Context

ADR 0102 set the lifetime of the main conversation only. The owner's request reports one-hour cache writes in a five-minute Sonnet session. Which helper made them is not established.

Claude Code has a second setting, `subagentPromptCacheTtl`, for subagents, workflows, and background and helper requests such as compaction and session titles (`code.claude.com/docs/en/settings-reference`).

## Decision

A Claude Code launch writes a role's effective `x-churn.promptCacheTtl` to both `promptCacheTtl` and `subagentPromptCacheTtl` in the launch's `settings.json`. Where the role has none, it writes neither. It sets no environment variable or flag for the lifetime.

These rules of ADR 0102 stay:

- The values are `5m` and `1h`. `workerDefaults` may set one, and a role's own value wins.
- Where neither sets it, the lifetime changes nothing in the launch or the role's hash.
- A role on another harness does not inherit the default, and gets no warning for it. If it declares the key itself, loading warns and the value has no effect.
- This repository's factory sets the `5m` default, and `1h` for the tester-fixer and the integration worker.
- An older runtime refuses the key, so the selected release must support it before the owner merges a change that sets it.

Both settings need Claude Code v2.1.242 or later. For requests outside the main conversation, the precedence is `FORCE_PROMPT_CACHING_5M`, then `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL`, then the setting, then `ENABLE_PROMPT_CACHING_1H`, then the default. For the main conversation it is the same, with `CLAUDE_CODE_PROMPT_CACHE_TTL` as the variable. Inherited `CLAUDE*` variables are dropped at launch, but an account's `env` and managed settings can still override the setting.

## Consequences

- One value in the factory now covers both kinds of request.
- A `1h` role now also asks for one-hour helper writes, which cost more.
- The setting is a request, not proof. Only the recorded usage shows what lifetime was billed.
- The definition format does not change.

## Alternatives considered

- The main conversation only, as in ADR 0102: helper requests of a five-minute role keep their own default.
- A separate key for helpers in the definition: no role has asked for two lifetimes, and it changes the definition format.
- `FORCE_PROMPT_CACHING_5M`: it forces five minutes on every request, so a `1h` role could not have one hour.
