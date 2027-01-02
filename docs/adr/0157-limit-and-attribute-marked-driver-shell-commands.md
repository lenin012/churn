# 0157: Limit and attribute marked driver shell commands

- Status: proposed
- Date: 2027-01-02
- Supersedes: in part, the sentence of [0132](0132-project-wide-driver-delegation.md) that shell `churn merge` and other direct shell calls retain their existing authority and attribution, and only for the commands below.
- Related: [0072](0072-start-a-claude-code-driver-session.md), [0136](0136-start-a-codex-driver-session.md), [0154](0154-show-a-read-only-project-recap.md)

## Context

A driver session's shell carries the environment mark `CHURN_DRIVER`. Under 0132 a command run there had the same authority and attribution as one that the owner typed in a terminal of their own. So the driver's shell could issue its own grant, answer the choice of a public name, and pass words on without the records saying so.

## Decision

- Any worker-harness mark, `CHURN_DRIVER` among them, must refuse `churn driver-grant issue` and `churn driver-grant revoke`.
- `CHURN_DRIVER` must refuse `curate answer` to a pending batch that has a question of kind `public_name`. The whole batch is refused, and nothing is recorded.
- `curate new`, `curate answer` and `say` run with `CHURN_DRIVER` record `"carriedBy": "driver"`. Without the mark the field is left out.

The mark counts when it is set, even to an empty value. It is not authentication: a process can unset it, and it does not show who typed. Words that the owner types with `!` in the session run in the same shell, so they are marked too.

The relay, its grant and its six operations do not change. Shell `churn merge`, `churn cancel`, `churn hold` and `churn release` do not change either.

Older records are not backfilled. Of `churn recap`, only the text shows what the driver carried; `--json` and the dashboard do not.

## Consequences

The records separate what the driver's shell passed on from what was run elsewhere, and the driver's own shell cannot by accident give itself a grant or settle a public name. It costs one nullable column on requests, and the owner needs a second terminal to issue or revoke a grant and to answer a batch that asks for a public name.

## Alternatives considered

- Accept a marked public-name answer and attribute it: the owner chose refusal.
- Ask for a prompt, code or password as proof of who typed: out of scope.
