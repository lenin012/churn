# 0126: Codex allowance readings stay fresh for one hour

- Status: proposed
- Date: 2027-01-01
- Supersedes in part [0121](0121-gate-codex-workers-on-recorded-allowance.md): the five-minute Codex freshness duration.

## Context

Codex readings come from settled sessions, so a five-minute freshness limit often leaves workers running one at a time even when the recorded allowance remains available.

## Decision

A Codex reading is fresh from its observation through exactly 60 minutes afterward, inclusive. Future observations are not fresh. This duration applies both to admission and to displayed usage.

The source and merge rules of ADR 0121 remain. Admission still requires a primary window and every stored window to be fresh with its reset strictly ahead. An unreset window at 95 % or more holds starts until the latest qualifying reset regardless of observation age. All other readings are slow. Displayed usage is hidden after its window resets or its reading becomes stale.

## Consequences

- Complete readings can keep admission open and usage visible for longer without asking the provider.
- The reading may be older when used, while the existing hold and reset rules continue to apply.
