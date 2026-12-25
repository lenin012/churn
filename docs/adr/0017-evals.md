# 0017: Benchmarks reuse the engine and are graded by checks first

- Status: superseded by [0025](0025-no-daemon-tables-events-herdr-app.md)
- Date: 2026-12-25

## Context

The owner wants "evals for the agents themselves". The spec has `benchmarks/` (tasks pinned to commits, compared across models) and `scorers/` (a model grades finished runs against a rubric). Anthropic's eval guidance: grade outcomes rather than paths, isolate each trial, keep transcripts.

## Decision

`sf bench <suite>` runs each task once per configuration. A **trial** is a work item with three differences: its worktree starts at the task's pinned commit, it runs only the suite's stage, and it never merges.

A trial passes if the stage's checks pass and the task's hidden checks, if any, pass. Hidden checks are listed in `x-sf.checks` of the task file. They run after the worker has finished, and are never part of its brief.

Each trial writes `result.json`: configuration, pass or fail, each check's result, attempts, duration, and transcript path. The command prints one row per configuration.

Scorers are parsed and validated. Running them comes after v0.1. A scorer's grade must never change a check's result.

## Consequences

- A change to a role's prompt or model can be compared before it is applied.
- Trials use real tokens and the same worker slots as other work.
- `successCriteria` is required by the spec but shown only to people until scorers run.
- The task files sit in the repository, so a worker could find them. Real holdout tests need a place outside it.

## Alternatives considered

- **Model grading first.** It costs tokens and needs its own calibration before it can be trusted.
- **An outside eval framework.** It would not know about worktrees, hc, or our roles.
