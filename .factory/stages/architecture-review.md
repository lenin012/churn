Review the branch with `git diff main...HEAD`. Check that:

- each change traces to a finding of the assessment;
- behavior is unchanged, except where a finding marked `fix now` intends the change;
- the report under `docs/architecture/` is committed and matches the assessment;
- follow-ups are text only, and nothing submits them;
- no code changes the decision of an ADR.

Report `approve` if it can be merged as it is. Otherwise report `changes_requested` with each finding on its own line.
