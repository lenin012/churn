Read the plan and each mockup that its `screens` block names. If your brief has the whole diff, read the branch too: `git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options main`.

This lane takes no screenshots. Ignore the evidence directory of this brief, and never ask for a capture or report a missing one. In every report, first or repeat, say explicitly: "No screenshots were reviewed."

Judge from the code whether each changed screen does what the plan and its mockup ask for. Code that does not is wrong behavior. Name the screen and the region of a finding about a screen, and the file and line of any other. A changed screen that the `screens` block does not map to a mockup is a required finding.

Follow your rules for a first or a repeat review, and read the plan and the mockups in both. Record each finding as your brief's findings format says. Report `changes_requested` only if a required finding remains. Otherwise report `approve`: the owner then looks at each changed screen.
