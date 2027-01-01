# 0127: A role may declare a default model for Claude Code sub-agents

- Status: proposed
- Date: 2027-01-01
- Supplements: [0004](0004-open-factory-spec.md), [0019](0019-roles-render-to-isolated-launches.md), [0046](0046-external-requests-wait-for-hand-in.md) and [0098](0098-reserve-adr-numbers-at-hand-in.md)

## Context

A role may delegate reading and search to sub-agents while retaining a different model for its own work. The choice must belong to the isolated worker session, including a resumed session, rather than to an account or global configuration.

## Decision

A worker role may declare `x-churn.subagentModel` as a nonblank string, using the existing model override validation. Shared `router:` models are unsupported. Omission and `null` mean no declaration; a non-null value in `workerDefaults` is rejected because each role makes its own choice. A declared value is part of the loaded definition and its hash; omission and `null` leave both unchanged.

For a Claude Code worker, Churn sets `CLAUDE_CODE_SUBAGENT_MODEL` in the child process startup environment after account and secret resolution, for both fresh and resumed launches. It leaves the worker's own model, effort, arguments and settings alone. An undeclared role receives no Churn-added variable. Each launch receives its own environment, so the declaration does not leak to later workers. This is a default: a model specified by an Agent call or sub-agent definition, including `inherit`, takes precedence. Churn does not set `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`.

The brief of a declaring role reminds the worker that sub-agents are for search and reading only; they do not plan, review, or write code. Codex workers disable sub-agents and ignore the declaration; definition loading warns for Codex and warns that the declaration is ignored on the Codex alternate of a Claude Code role.

This is a Churn extension, not a change to the Open Factory Spec. Older Churn releases that do not recognize the extension cannot load a declaration; select a compatible runtime before adopting it.

## Documentation

The owner supplied excerpts checked on 2027-01-01 from the official [environment variables](https://code.claude.com/docs/en/env-vars.md), [model configuration](https://code.claude.com/docs/en/model-config.md), [sub-agents](https://code.claude.com/docs/en/sub-agents.md), and [CLI reference](https://code.claude.com/docs/en/cli-reference.md). Claude Code reads environment variables at startup; the sub-agent variable accepts aliases and full model names, and `inherit` is equivalent to unset. The variable supplies a default rather than overriding an explicit sub-agent model.

## Consequences

The role can choose a default without changing the primary model. Explicit sub-agent choices and Claude Code's own behavior still determine the effective model. The declaration does not enable sub-agents on Codex.
