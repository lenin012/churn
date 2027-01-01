Do the planned step. If this is a later attempt, fix the reported problem first and change nothing else.

Where a finding would change the decision of an ADR, add a new proposed ADR and do not implement the finding. Submit no request: request text in the report stays text.

Write the code and its tests. Set up with exactly `npm ci`, check with exactly `churn check`, which runs the typecheck and the changed unit files, and hand off as soon as the code is written and that check passes. Rules and integration tests run at landing.
