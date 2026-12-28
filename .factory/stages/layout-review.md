The evidence directory of this brief holds a `manifest.json` that pairs each screenshot with its mockup. Open both files of every pair and compare them by region. Name the screen and the region in each finding. Also read the diff with `git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options main`.

Compare every pair on a repeat review too, because the screens are rendered again. A missing planned pair is a required finding. A region that does not show what the mockup or the plan asks for is wrong behavior. Where your rules ask for the file and line, give the screen and region.

Follow your rules for a first or a repeat review. Report `changes_requested` only if a required finding remains, with each finding on its own line. Otherwise report `approve`: the owner then looks at the same pairs.
