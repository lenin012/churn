Carry out the plan, using the factory definition reference in your brief. Edit only this project's `.factory/` files, where the reference or your brief says they are, and never product code. If this is a later attempt, fix the reported problem first and change nothing else. If the plan is wrong, report `failed` and say why.

Keep the definition loadable: every role and prompt file that it names exists, in the same change. Give each role the least access that its work needs. Drop or weaken no check.

If the result is a patch of the project home, run no check. Otherwise check with exactly `churn check`; run no test. The `definition` check runs at the merge, not in `churn check`. Say in your report which running orders the change affects.
