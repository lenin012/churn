# 0115: A repeat review and the tester-fixer get the changed files, and one-file diffs on demand

- Status: proposed
- Date: 2026-12-29
- Supersedes in part [0086](0086-follow-up-reviews-check-findings-and-fixes.md): that a repeat review's brief holds the whole diff.
- Superseded in part by [0117](0117-unify-worker-briefs.md) (proposed): that a first review of a work order's code keeps the whole diff.
- Superseded in part by [0151](0151-bound-review-and-tester-fixer-briefs.md) (proposed): that the brief holds the diff of a path that no command can name, above the limit.

## Context

The owner asked for smaller briefs for the tester-fixer and the repeat review. A whole diff pasted into a brief is read in full, although a repeat review has the earlier findings and the fix, and a tester-fixer has the findings and the failed checks.

## Decision

**The list.** The briefs of the tester-fixer and of a repeat review with a baseline give, in place of the whole diff, the changed files with their line counts, between the commit where the change left its target and the commit that the attempt starts from. A baseline is an earlier review with finding records (0114) whose commit is still in the repository. A first review, a review without a baseline and a review of a home patch keep the whole diff. The fix diff stays in a repeat review's brief.

**The command.** The launch allows one exact command for each listed file, between those two full commit ids:

`git --no-pager --literal-pathspecs -c core.fsmonitor=false diff --no-ext-diff --no-textconv --no-color --find-renames <from> <to> -- <path>`

The adapter builds each rule from the ids and the path, so that no caller passes it a command. A path with anything but letters, digits, spaces and `_ . / @ + = , ( ) [ ] -` gets no rule, and the brief holds its diff instead.

## Consequences

- The brief grows with the number of files, not with the size of the change, and the worker opens what it needs.
- A rename shows as the whole deletion of one file and the whole addition of another, because a command names one file.
- The roles' staged-diff permission stays wider than these rules, by the owner's choice.
- The rules do not control what Claude Code itself runs as read-only.
- Cost: more commands, and a worker may leave a file unread that it should have read.

## Alternatives considered

- **Two paths for a rename.** The owner allowed one literal file.
- **A rule with a wildcard.** It would allow other commits and options.
- **A file in the run directory for each diff.** The commands need no copies, and Claude Code saves a long output to a file by itself.
