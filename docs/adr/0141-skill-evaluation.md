# 0141: The owner compares a skill with paired isolated worker trials

- Status: proposed
- Date: 2027-01-01

## Context

The owner needs evidence of a skill's effects before adopting it. A skill may help tasks that fit it while adding cost to other work.

## Decision

The owner initiates an evaluation. Preview is read-only. Consent to generate scenarios and consent to run trials are separate; neither implies the other. Scenarios are data, not commands to the runtime: they name a brief, a pinned repository commit and declared checks. Generated scenarios are validated before publication and can be edited by the owner.

Each comparison uses fresh isolated workers with and without the candidate, preserving the other effective skills. The normal worker admission, account, harness, permission, setup, trust and execution safeguards apply. Write-capable results receive independent read-only review. Records and reports remain local. An evaluation creates no work order, proof, test-line turn or merge.

## Consequences

The owner can compare observed outcomes and costs without adopting the candidate. Trials consume worker capacity and model usage; their results are observations, not guarantees of future performance.

An interrupted evaluation leaves its throwaway checkout for the owner to remove; the recovery command names it.

## Alternatives considered

- Run an ordinary work order: it creates order state and proofs and does not provide a controlled comparison.
- Generate and run in one consent step: the owner cannot inspect scenarios before paying for trials.
