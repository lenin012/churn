# 0061: `sf onboard` bootstraps a factory from a static starter

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It adds a one-time exception, at bootstrap only, to how a change reaches the default branch ([0028](0028-a-merge-lands-the-proved-commit.md), [0048](0048-named-tests-at-the-station-full-checks-at-merge.md), [0049](0049-a-review-approves-each-change.md)).
- Related: [0062](0062-prove-check-changes-from-the-landing-commit.md) (proposed) proves the checks that the first order changes.

## Context

Today the owner gives a repository a factory by copying this one's `.factory/` and editing it by hand ([ONBOARDING](../ONBOARDING.md), steps 3 and 4). A starter must work before anyone knows the repository's stack. No factory exists yet that could plan or review its own creation.

## Decision

This is the plan. None of it is built yet.

**One owner command.** `sf onboard <repo>` takes only `--id`, `--account`, and `--yes`. It prints one summary and asks for one confirmation, unless `--yes` is given. It uses no model. It has no bootstrap role, check-only mode, question protocol, or answers file.

**Preflight comes before any write,** and each refusal says what the owner must do.

- The account is the only eligible one; otherwise `--account` is required ([0022](0022-launch-sets-the-login-and-marks-the-worker.md)).
- The default branch must be checked out; otherwise the command says to switch to it.
- The repository's owner and name come from `origin`, or from the only other usable remote. Without one, they are a stable local owner label and the checkout's basename.

**The starter is static.** It keeps the existing roles and the blueprint that goes from approval to merge, with no gate stage, under `merge.policy: auto`. It omits project memory and the install commands of the workers. Its checks pass, and each says in its output that it is a placeholder; this includes `typecheck`, which [0051](0051-an-implementer-runs-only-the-typecheck.md) requires. It protects `.factory/**` and secret paths.

**Four effects, in order:**

1. Write `.factory/`.
2. Commit only that path, once, on the local default branch.
3. Register the checkout in `config.yaml` ([0024](0024-terminals-are-found-by-labels.md)).
4. Hand in one planned order as the owner, and print its ID and how to watch it.

**The confirmation, or `--yes`, authorizes that one commit.** The starter commit has no order, review, or proof. The exception covers no later change.

**The first order adapts the factory.** Its fixed goal, kept beside the starter, is to adapt the checks, the install and setup, and the related configuration, with file and line evidence for each. It keeps the roles and the blueprint. A worker that would have to guess reports `needs_input`.

**It uses the owner's route** ([0027](0027-intake-wakes-and-the-foremans-three-tools.md)) with the fixed slug `adapt-the-factory`. The command looks the order up first and, if it exists, prints its ID. It adds no key and no table, and `order.ts` does not change.

**Later merges are ordinary.** A review's `approve` leads to the merge with no gate stage, so a later approved order normally lands on the local default branch without a question, subject to the existing checks and the exception for protected paths ([0030](0030-merges-wait-in-line-and-a-failed-merge-is-an-event.md)). Only the owner may change the policy. Nothing is pushed. The first order touches `.factory/**`, so it stops for the owner to read the diff and merge it, under 0062.

**A second run resumes from the checkout, the config, and the order only.** There is no onboarding phase state, under `SF_STATE_DIR` or elsewhere.

| Step | Recognized by |
|---|---|
| Write | `.factory/` is absent, so it is written. One that matches the starter file for file is kept, committed or not. Any difference is refused, whoever made it. |
| Commit | A matching, tracked, and clean `.factory/` on the default branch. |
| Registration | The checkout's path in the config. |
| Hand-in | The factory's order with the fixed slug. |

## Consequences

- A repository gets a working factory from one command, with no model and no knowledge of its stack.
- Cost: an unreviewed and unproved commit lands on the local default branch.
- Cost: a partly written `.factory/` differs from the starter and is refused. The owner removes it and runs the command again.
- Cost: so does a run after the first order has adapted the factory, or after any edit of it.
- Cost: until the first order lands, the checks prove nothing about the stack. An order that lands before then is checked only by its review.

## Alternatives considered

- **A model that writes the factory, with questions and an answers file.** It adds a protocol and a role before there is a factory to hold either. The first order does the same reading under review.
- **Stored onboarding phases.** They can disagree with the checkout. The four results can each be seen where they are.
- **A new intake key for the first order.** The fixed slug already names it.
- **A normal work order that creates the starter.** An order needs a factory and a registered checkout, which are what is being made.
