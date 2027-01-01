# 0133: Version runtime releases

- Status: proposed
- Date: 2027-01-01
- Supersedes: [0082](0082-installations-run-owner-selected-releases.md) in part, for the default update target only.
- Changed in part by [0144](0144-keep-plain-runtime-updates-forward-only.md) (proposed), for the default target rule when a runtime is selected; it also clarifies one-time version recording.

## Context

An installation needs a recognizable version and notes before its owner selects a checked runtime copy.

## Decision

The owner cuts local annotated tags named `vMAJOR.MINOR.PATCH`, with canonical nonnegative decimal components. The target is the pinned local default branch commit in the bound source main checkout. Versions rise numerically from the highest stable tag reachable from that commit. Lightweight stable tags count as versions without notes.

The first tag says there is no earlier release range. Later annotations list recorded default-branch landings in the preceding tagged Git range, grouped by feature and including reserved ADR numbers. The owner classifies definition format, database and command output changes for each entry before confirming. Cutting does not push tags.

Plain update selects the highest stable version reachable from the source default branch. An explicit commit may select an unversioned copy. Preview shows the same pinned candidate and notes without selecting it. Every candidate remains subject to the checks and source binding of ADR 0082.

The installation records successfully selected copies and their optional version metadata. `churn releases` lists copies still present and identifies the exact current copy. Legacy selections contribute their current and previous entries; older folders no longer named there have no authoritative installation record.

Rollback selects a previously installed copy without changing Git history or work. The switch guard, database compatibility checks, backups and explicit restoration rules of ADR 0082 remain in force.

After a rollback to a runtime from before this decision, `churn releases` is unavailable until a newer release is selected again. A switch made by that runtime drops the inventory, which then starts again from the current and the previous copy.

## Consequences

Tags and notes are local and do not publish artifacts. Classifications depend on the owner's judgment, and installed copies without stored version metadata remain usable as unversioned copies.
