If your brief has the whole diff, review the branch with `git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options main`. In every review, check that:

- each change traces to a finding of the assessment;
- behavior is unchanged, except where a finding marked `fix now` intends the change;
- the report under `docs/architecture/` is committed and matches the assessment;
- follow-ups are text only, and nothing submits them;
- no code changes the decision of an ADR.

If your brief offers `too_large`, report `approve` if it can be merged as it is. Otherwise report `changes_requested`.

For every other review, follow your rules for a first or a repeat review. A failed check is a required finding, since each is wrong behavior or work outside the plan. Report `changes_requested` only if a required finding remains. Otherwise report `approve`.

Record each finding as your brief's findings format says.
