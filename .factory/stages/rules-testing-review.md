If your brief has the whole diff, review the branch with `git --no-pager -c core.fsmonitor=false diff --cached --no-ext-diff --no-textconv --submodule=short --merge-base --end-of-options main`. Record each finding as your brief's findings format says, with its file and line. You run no check, so say what others must run, and never report a result that you did not read.

**A catalogue order** changes only `docs/rules-catalogue.md`. Check that each entry has an id, one sentence, an ADR and code citation that says what the entry claims, and its coverage or `gap`. Check that every area is there, and that defects are reported and not fixed.

**A test order.** A test order names one area, and may name a range in it by its first and last entry ids. It covers exactly the entries of that range, in catalogue order and with both ends included; without a range, it covers the whole area. For example, in the Landing area, `landing-01` through `landing-15` covers only that range. If either end is not in the named area, or the ends are reversed, the order stops with `needs_input`, with no guess and no broader scope. Check that:

- the request names one area and refers to the approved catalogue on `main` (`git --no-pager show --no-textconv main:docs/rules-catalogue.md`), and the catalogue is unchanged;
- the report maps every covered entry, and no other, to a passing pure test that would fail if the rule broke, and each new test name starts with the entry's id;
- for a range order, each new test and helper is in a file that holds only that range, and the diff edits, renames or deletes no file under `packages/*/test/` already on `main`; an unchanged passing test still counts;
- generators are small, deterministic and seeded, a failure prints its seed, and no dependency was added;
- each `src/` change is an extraction that keeps behavior;
- no integration test was removed or weakened, and those that may be redundant are listed;
- the tests start no process and touch no owner state. Give the evidence: the imports that you read, also of the helpers.

Choose two or three mutations of the tested code that the tests must catch. If the report of the work does not have their results yet, report `changes_requested` and give each one's file, line, change and the test that must fail. Missing mutation results are a required finding. Before you approve, read the results and list them in your report. On a repeat review, keep the mutations that the previous review chose. Choose another only for tested code that the fix changed.

**What must run before landing.** Put this in your report:

- If the change touches any `src/` file, the owner must run `churn full-check <commit>` before answering `merge`. Only the owner starts each explicit full check. It runs the checks of every level. The commit must be the exact final landing candidate: the head of this branch, with `main` in its history. `git --no-pager -c core.fsmonitor=false log --no-show-signature --oneline --end-of-options HEAD..main` shows whether `main` has moved. If it has, the branch must be rebased first. If the candidate changes for any reason, the check must run again, and the owner must approve again before landing. A proof on another commit, or a run after the landing, is not a proof before the landing.
- The merge itself rebases the branch if `main` has moved, and nothing makes it wait for a full check of the new commit. Report this limit. If the commit that landed is not the one checked, the check must also run on the landed commit.
- If only tests or the catalogue changed, the quick gate of the merge is enough.
- For a test order, the time of the merge's gate on the owner's Mac must be reported after the landing, from `churn timing <order id>`, against the target of about one minute. Until then write `not measured`.

Follow your rules for a first or a repeat review. Report `changes_requested` only if a required finding remains, else `approve`. Your approval only opens the owner gate. The driver may recommend approval, but only the owner's own exact reply, `merge <code>`, approves. Ask for no screenshot: this lane has none.
