# 0144: Keep plain runtime updates forward-only

- Status: proposed
- Date: 2027-01-01
- Supersedes: [0133](0133-version-runtime-releases.md) in part, for the default target rule when a runtime is selected.
- Related: [0082](0082-installations-run-owner-selected-releases.md)

## Context

The highest stable tag reachable from the default branch can name a commit older than the selected runtime, or one on a diverged history. Selecting it silently can move an installation away from its intended runtime. An already selected copy may also predate version recording.

## Decision

Plain update still resolves one highest numeric stable tag reachable from the bound source's local default branch and prints its candidate and notes. With a selected runtime, it may switch only to a descendant of the selected commit. If the candidate is an ancestor, the installation is ahead: report success without switching. If the histories diverged, refuse and advise `--commit <rev>`. Do not fall back to another tag. An explicit `--commit` and the first update are not subject to this ancestry rule. Preview only prints the candidate and notes.

If a candidate names the selected commit and that exact installed copy has no recorded version, a non-preview update records the candidate's stable version once on that copy. It preserves any existing version, even if another tag later names the same commit. This metadata-only update does not prepare or switch a runtime. Other installed copies, including copies of the same commit, keep their own metadata.

Source binding, checks for a new runtime, and rollback remain as in [0082](0082-installations-run-owner-selected-releases.md). This also clarifies the version recording described in 0133.

## Consequences

Plain update cannot silently move backward or across diverged history. The owner can select such a commit explicitly. A copy's first recorded version remains authoritative rather than following later tags.
