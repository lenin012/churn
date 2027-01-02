# 0158: Record feedback from every agent role in the project's records

- Status: proposed
- Date: 2027-01-02
- Supersedes: nothing. It qualifies the tool lists of [0027](0027-intake-wakes-and-the-foremans-three-tools.md), [0032](0032-the-curator-turns-a-request-into-work-orders.md) and [0037](0037-a-lead-orders-the-queue.md), and nothing else in them.
- Related: [0128](0128-store-agent-feedback-with-attempts.md), [0130](0130-project-scoped-driver-relay.md), [0132](0132-project-wide-driver-delegation.md), [0154](0154-show-a-read-only-project-recap.md)

## Context

The owner asked to see feedback from every agent role in the report and the recap. Under 0128 only a worker can leave a note, on its attempt. The driver, curator, foreman and lead have no attempt, and meet friction too.

## Decision

The driver, curator, foreman and lead each may record a feedback note, under the label rules and the 600 code point limit of 0128. Notes are stored per project, apart from attempts. Worker feedback stays with its attempt.

- Each driver note is added. A Pi run of the curator, foreman or lead has one note, which a later one of the same run replaces.
- The runtime, not the caller, sets the role, project and run of a note. This is attribution, not authentication.
- A note must stay out of decisions, results, briefs and later runs. It decides nothing and asks nobody.
- The report and the recap show notes read-only, as quoted data. The dashboard does not show them.

Recording a note is not a relay action of 0130 or 0132, and needs no grant. The recap of 0154 gains a section for the notes; it still writes nothing.

The curator, foreman and lead each get a `feedback` tool beside the tools of 0032, 0027 and 0037. Calling it ends no run and counts as no action.

## Consequences

The owner can see friction from every role in one place. It costs one table, one more tool in each role's list, and notes that are optional and may be cut short.

A curator's runs on one request resume one session. An earlier run's note is taken out of what the model gets, but text that Pi itself has compacted into a summary of a long session is not filtered, and can reach a later run that way.

## Alternatives considered

- Columns on the recorded Pi runs: a lead run has none there, and a run is recorded only when it ends.
- Record notes as operations or decisions: those record actions.
- A view across projects or a model summary: not asked for.
