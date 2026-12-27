# 0061: `churn onboard` bootstraps a factory in a project home from a static starter

- Status: proposed
- Date: 2026-12-27
- Supersedes: nothing. It adds a one-time exception, at bootstrap only, to how a commit is approved ([0070](0070-home-approval-and-landing-proofs.md), proposed).
- Related: [0069](0069-project-homes-pin-declarations.md) (project homes), [0070](0070-home-approval-and-landing-proofs.md) (approval and the patch-only order), [0062](0062-prove-check-changes-from-the-landing-commit.md) (changed checks), [0071](0071-work-installations-use-the-model-gateway.md) (the models of a work starter, proposed).

## Context

Without a command, the owner gives a repository a factory by copying this one's `.factory/` and editing it by hand. A starter must work before anyone knows the repository's stack. No factory exists yet that could plan or review its own creation. The repository may not be able to carry factory files.

## Decision

**One owner command.** `churn onboard <repo>` takes `--id`, `--account`, `--side` ([0068](0068-admit-repositories-by-installation-side.md)), `--home` and `--yes`. It prints one summary and asks for one confirmation, unless `--yes` is given. It uses no model. It has no bootstrap role, question protocol or answers file.

**Home first.** The factory goes into a project home ([0069](0069-project-homes-pin-declarations.md)): the one given by `--home`, else `homes/<id>` beside the user config. The code checkout is not written to. A checkout that has a `.factory/` and no home is refused and pointed to `churn home migrate`.

**Preflight comes before any write,** and each refusal says what the owner must do.

- The account is the only eligible one; otherwise `--account` is required ([0022](0022-launch-sets-the-login-and-marks-the-worker.md)).
- The default branch must be checked out; otherwise the command says to switch to it.
- The repository's owner and name come from `origin`, or from the only other usable remote. Without one, they are a stable local owner label and the checkout's basename.

**The starter is static.** It keeps the existing roles and the blueprint that goes from approval to merge, with no gate stage, under `merge.policy: auto`. It omits project memory and the install commands of the workers. Its checks pass, and each says in its output that it is a placeholder; this includes `typecheck`, which [0051](0051-an-implementer-runs-only-the-typecheck.md) requires. It protects `.factory/**` and secret paths.

**Its effects, in order:**

1. Create the home with the starter.
2. Commit it, once, in the home.
3. Declare the installation's side, if `--side` adds one.
4. Register the home, with that commit as the approved one.
5. Hand in one order as the owner, and print its ID and how to watch it.

**The confirmation, or `--yes`, authorizes that approval.** The starter commit has no order, review or proof. The exception covers no later commit.

**The first order only returns a patch** (0070). Its fixed goal, kept beside the starter, is to adapt the checks, the install and setup, and the related configuration to the code, with file and line evidence for each. It keeps the roles and the blueprint. A worker that would have to guess reports `needs_input`. The owner applies the patch, commits it in the home, and runs `churn home approve`, which runs the new checks. Nothing lands in the code repository, and nothing is pushed.

**It uses the owner's route** ([0027](0027-intake-wakes-and-the-foremans-three-tools.md)) with the fixed slug `adapt-the-factory`. The command looks the order up first and, if it exists, prints its ID.

**A second run resumes from the home, the config and the order only.** There is no onboarding phase state.

| Step | Recognized by |
|---|---|
| Create | The home holds the starter file for file. A missing or empty folder is written; anything else is refused. |
| Commit | The home's one commit holds exactly the starter. |
| Registration | The checkout's entry in the config has a home. From then on the home is not compared with the starter. |
| Hand-in | The factory's order with the fixed slug. |

## Consequences

- A repository gets a working factory from one command, with no model, no knowledge of its stack and no file of the factory in it.
- Cost: an unreviewed and unproved commit is approved.
- Cost: an unregistered home that was edited is refused. The owner moves it away or gives another `--home`.
- Cost: until the owner approves the adapted factory, the checks prove nothing about the stack. An order that lands before then is checked only by its review.

## Alternatives considered

- **A starter committed to the code repository.** A work repository cannot carry it, and there would be two routes to keep.
- **A first order that commits to the home.** A worker would then change the rules without the owner reading them.
- **A model that writes the factory, with questions and an answers file.** It adds a protocol and a role before there is a factory to hold either. The first order does the same reading.
- **Stored onboarding phases.** They can disagree with the home. Each result can be seen where it is.
- **A normal work order that creates the starter.** An order needs a factory and a registered checkout, which are what is being made.
