# 0102: A factory sets the prompt cache lifetime, and a role may override it

- Status: superseded by 0107
- Date: 2026-12-28
- Superseded by: [0107](0107-share-claude-code-worker-cache-lifetime.md) (proposed)

## Context

A five-minute cache write is billed at a lower rate than a one-hour write, but a longer pause lets the cache expire, and the context is written again. On a subscription within plan usage, Claude Code gives the main conversation one hour by default (`code.claude.com/docs/en/prompt-caching`, read through Context7).

The owner replayed every Claude Code worker transcript of this project from three days: 269 sessions, 4,437 model calls. "Late calls" came more than 5 minutes after the previous request, while the cache was still live. The cost is that of the five-minute lifetime against one hour, priced from the LiteLLM card:

| Role | Late calls | Cache cost at 5 minutes |
|---|---|---|
| planner | 0 of 532 | 17% to 34% lower, over these five roles |
| reviewer | 0 of 499 | |
| rules-tester | 0 of 226 | |
| implementer | 4 of 2,154 | |
| spiker | 1 of 516 | |
| tester-fixer | 36 of 442 | 4% to 7% higher |
| integration | 3 of 68 | 14% to 34% higher |

The long pauses of the last two are waits on `churn check`. In this factory, five minutes is the rule and one hour the exception.

## Decision

`x-churn.promptCacheTtl` is `5m` or `1h`. `workerDefaults` may set it, and a role's own value wins. Where neither sets it, a role launches and hashes as before.

A Claude Code launch writes the effective value, `1h` too, as the setting `promptCacheTtl` in the launch's `settings.json`. It sets no environment variable, flag or subagent setting.

- The setting accepts `5m` and `1h` (`code.claude.com/docs/en/settings-reference`), and needs Claude Code v2.1.242 or later.
- It covers the main conversation only. Subagents, compaction and titles have their own setting.
- Precedence: `FORCE_PROMPT_CACHING_5M`, then `CLAUDE_CODE_PROMPT_CACHE_TTL`, then this setting, then `ENABLE_PROMPT_CACHING_1H`, then the default.

Inherited `CLAUDE*` variables are already dropped at launch. An account's own `env` can still override the setting, and so can managed settings.

A role on another harness does not inherit the default, and gets no warning for it. If it declares the key itself, loading warns and the value has no effect.

This repository's factory sets the `5m` default, and `1h` for the tester-fixer and the integration worker. An older runtime refuses the key, so before the owner merges a change that sets it, the selected release must support it; if it does not, the owner runs `churn update` first.

## Consequences

- Most workers pay the lower cache write rate, with one line in the factory.
- A new role inherits five minutes, also if it pauses for longer. Someone must notice that and declare `1h`. The replay has no figures for the architect and the layout renderer, which inherit it too.
- The replay covers three days of one project. A change in how long checks take can change the answer for a role.
- An older runtime refuses the key as invalid.
- The setting is a request, not proof. Only the recorded usage shows what lifetime was billed.

## Alternatives considered

- Only a role's own value, with no default: nearly every role here would repeat the same line, and a new one would miss it.
- `5m` as the only value: the two roles that wait on checks could not leave a five-minute default.
- Five minutes for every role: it costs more for the tester-fixer and the integration worker.
- `FORCE_PROMPT_CACHING_5M`: it also covers subagents and overrides every other choice.
- `CLAUDE_CODE_PROMPT_CACHE_TTL`: an environment variable, where each launch already has a settings file.
