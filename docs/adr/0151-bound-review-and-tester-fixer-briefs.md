# 0151: Bound the patches that a reviewer's or tester-fixer's brief pastes, and give the rest as readable files

- Status: proposed
- Date: 2027-01-01
- Supersedes in part [0086](0086-follow-up-reviews-check-findings-and-fixes.md): that a repeat review's brief holds the previous report word for word and always the fix diff.
- Supersedes in part [0115](0115-scope-review-brief-diffs.md): that the brief holds the diff of a path that no command can name, above the limit.
- Supersedes in part [0117](0117-unify-worker-briefs.md): that the sections of 0086 keep their content, and what stays inline above the limit.

## Context

The owner asked for smaller briefs for the reviewer and the tester-fixer. A repeat review pastes the whole fix diff and the previous report, and neither has a size limit. A brief is read in full.

This decision covers an attempt that returns no home patch and is either the blueprint's reviewer or of kind `verify`. Every other brief stays as it was.

## Decision

**The limit.** One brief pastes at most 32,768 UTF-8 bytes of patch text in total, per-file fallbacks and the fix diff included. Exactly that many may stay. Above it, no patch is pasted and each comparison lists its files.

**Access.** The exact command is given only where the launch already permits it. Every other patch is in a patch file in the run folder, as Git prints it. A binary file shows only Git's marker. No shell rule is added.

**References.** Plans, typed review reports, stage and slice reports, and failed-check logs go to files that the launch may read one by one. Open findings, log excerpts and the owner's words stay inline. A review without finding records stays inline, because its prose is its findings.

A reference is a file in `references/` of the run folder that a brief names. It must be a file, not a link, that is really below the run folder, with a name that holds no wildcard. Claude Code gets one `Read` rule for each. Codex can already read the run folder, and gets no new rule.

**The header.** An in-scope brief states its size and what was moved.

**Unchanged:** the review's identity, the command grants, the continuity of findings ([0114](0114-store-typed-review-findings.md), [0138](0138-limit-repeat-review-findings.md)), and reviews of home patches.

## Consequences

- The size of a brief no longer grows with the size of the change, its plan or its reports.
- Cost: more reads, and a worker may leave a file unread that it should have read.

## Alternatives considered

- **New command grants.** The owner refused them.
- **A `Read` rule for the whole run folder.** It would open files that no brief names.
- **One patch file for each file.** It needs a rule and a name for each, while one file with line ranges does the same.
