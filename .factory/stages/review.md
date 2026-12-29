If your brief has the whole diff, review the branch with `git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options main`.

If your brief offers `too_large`, report `approve` if it can be merged as it is. Otherwise report `changes_requested`.

For every other review, follow your rules for a first or a repeat review. Report `changes_requested` only if a required finding remains. Otherwise report `approve`.

Record each finding as your brief's findings format says.
