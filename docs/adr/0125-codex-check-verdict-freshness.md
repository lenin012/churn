# 0125: Bind Codex check verdicts to the checked tree

- Status: proposed
- Date: 2027-01-01
- Supersedes: [ADR 0123](0123-worker-command-check-ins.md) in part, only for stale Codex verdict delivery

## Context

A check can finish after a running notice while the worker edits files. Returning its earlier verdict as current can mislead the worker.

## Decision

Codex check verdicts identify the tree actually checked when all checks and observations agree; otherwise freshness is unknown. A completed, uncollected verdict for a different current tree is dropped and a replacement starts, with an explanation. A repeat attached while a check is running receives the original verdict, marked stale with an instruction to retry when its attachment or delivery tree differs from the checked tree. Missing observations cannot establish freshness. The existing check-in, proof, selection and test-line rules stay in force.

## Consequences

An unchanged repeat collects its original verdict. A stale running verdict is consumed so that a later call can run a fresh check. Real process delivery remains subject to the existing IPC boundary.
