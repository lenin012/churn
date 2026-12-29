# 0102: A role may request the five-minute prompt cache

- Status: proposed
- Date: 2026-12-28

## Context

The owner wants a role to be able to request the shorter prompt cache lifetime. A five-minute cache write is billed at a lower rate than a one-hour write. On a subscription within plan usage, Claude Code gives the main conversation one hour by default (`code.claude.com/docs/en/prompt-caching`, read through Context7).

## Decision

A role may declare `x-churn.promptCacheTtl: 5m` in its own `worker.md`. `5m` is the only value, and `workerDefaults` must not set it. A role without it launches and hashes as before. On a harness other than `claude-code`, loading warns and the request has no effect.

A Claude Code launch writes it as the setting `promptCacheTtl` in the launch's `settings.json`, and sets no environment variable, flag or subagent setting.

- It needs Claude Code v2.1.242 or later.
- It covers the main conversation only. Subagents, compaction and titles have their own setting.
- Precedence: `FORCE_PROMPT_CACHING_5M`, then `CLAUDE_CODE_PROMPT_CACHE_TTL`, then this setting, then `ENABLE_PROMPT_CACHING_1H`, then the default.

Inherited `CLAUDE*` variables are already dropped at launch. An account's own `env` can still override the setting, and so can managed settings.

## Consequences

- A role that rarely pauses can pay the lower cache write rate.
- A pause of more than five minutes writes the expired context again, which can cost more than it saves.
- An older runtime refuses the key as invalid.
- The setting is a request, not proof. Only the recorded usage shows what lifetime was billed.

## Alternatives considered

- `FORCE_PROMPT_CACHING_5M`: it also covers subagents and overrides every other choice.
- `CLAUDE_CODE_PROMPT_CACHE_TTL`: an environment variable, where each launch already has a settings file.
- A `workerDefaults` value: one line would opt in every role, also those whose runs pause longer than five minutes.
- Accepting `1h`: nothing asks for it, and on a subscription it is already the default.
