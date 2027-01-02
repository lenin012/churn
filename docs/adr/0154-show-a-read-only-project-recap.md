# 0154: A project recap is read from the records and stored nowhere

- Status: proposed
- Date: 2027-01-02
- Supersedes: nothing. It replaces one part of [0110](0110-restore-historical-landing-times.md): "Only the report uses a restored time". The rest of 0110 stays.
- Related: [0065](0065-a-read-only-local-dashboard.md), [0096](0096-count-recorded-review-finding-kinds.md), [0114](0114-store-typed-review-findings.md)

## Context

The owner asked for a short account of one project: what needs the owner, what landed, what reviewers noted, what the driver did in the owner's name, what stopped and what it cost. The records hold most of this. Some of it was never recorded, such as the reason of an earlier block.

## Decision

**The recap only reads.** It must write nothing to any state database, and it stores no recap, cursor or new field.

**A restored landing time may date a landing,** on the command line and on the dashboard, and must be marked as restored. An observed time wins.

**Missing history is disclosed.** Where the records cannot show something, such as a database that cannot be read, the recap must say so. It must not show the missing part as empty or zero.

## Consequences

The recap can be run at any time and cannot disturb work. It costs a read of every state database each time, and its older history has gaps that it names but cannot fill.

## Alternatives considered

- Storing stop reasons and recap snapshots: the owner decided on no new stored data.
- Leaving restored landings out: the recap would then disagree with `churn report` on the same window.
