# 0113: The tester-fixer of a one-order feature starts cold

- Status: proposed
- Date: 2026-12-29
- Supersedes in part [0063](0063-one-plan-and-warm-implementers-for-a-feature.md), and nothing else of it:
  - The tester-fixer no longer resumes the implementer's session.
  - With no resumed tester-fixer, no resumed session is given its own system prompt instead of the recorded one.

## Context

The owner asked for the tester-fixer to get a smaller brief (work order "Give the tester-fixer and repeat review smaller briefs"). A resumed tester-fixer starts with the whole session of the implementer, including all that the implementer read and wrote, whatever its brief holds.

## Decision

**A tester-fixer always starts a new session.** It gets the goal, the plan, the review and the owner's directions from its brief, and reads the code that it needs. Only an implementer step resumes a session, under the conditions of 0063.

## Consequences

- The tester-fixer does not carry the implementer's context, and it is not the session that wrote the code that it fixes.
- Cost: it reads the code again. In 0063's measurements that took 3, 8 and 23 minutes.

## Alternatives considered

- **Keep resuming the implementer's session.** It saves the second reading, but the session then holds everything the implementer did, so a smaller brief changes little.
