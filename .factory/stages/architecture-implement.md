Do the planned step. If this is a later attempt, fix the reported problem first and change nothing else.

Where a finding would change the decision of an ADR, add a new proposed ADR and do not implement the finding. Submit no request: request text in the report stays text.

Write the code and its unit or rules tests. For new orders, edit existing integration files only when required for typecheck; do not add, repair or run integration tests. Set up with exactly `npm ci`, check with exactly `churn check`, which runs the typecheck and the changed unit files, and hand off as soon as it passes. Rules run at ordinary landing; integration does not.
