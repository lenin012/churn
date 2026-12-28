# How to write a lane

A lane is a named route of work in `x-churn.lanes.<id>` of `factory.yaml`, with its own blueprint and, if it needs them, its own checks. The id is lower-case letters, digits and hyphens, and starts with a letter.

## Which tree to edit

- A factory in the repository: its `.factory/`.
- A factory in a project home: the home's `.factory/`. A worker on an order for the home edits the copy `.churn-home/.factory/`, never a `.factory/` of the code.

## Example

In `.factory/factory.yaml`. The check, roles and prompt files stand for your project's own.

```yaml
x-churn:
  lanes:
    docs:
      goal: >-
        Write or repair the user documentation. The owner approves each change. Not for a change of code.
      checks: # added to the factory-wide checks, which this lane runs too
        links:
          run: 'node scripts/check-links.mjs'
          level: station
          timeoutMinutes: 5
      blueprint:
        worker: foreman
        start:
          to: plan
        stages:
          plan:
            worker: planner
            inputs: The request.
            outputs: A numbered plan with the pages to change.
            prompt:
              file: stages/plan.md # .factory/stages/plan.md
            to: write

          write:
            worker: implementer
            inputs: The plan, and any failed check, review findings or directions of the owner.
            outputs: A short summary of what changed and why.
            prompt: Carry out the plan. If this is a later attempt, fix the reported problem first.
            x-churn:
              checks: [typecheck, links] # factory-wide and added checks
            to: review

          review:
            worker: reviewer
            inputs: The plan, the summary and the diff.
            outputs: Findings, each with a file and line.
            prompt:
              file: stages/review.md
            gates: # an owner gate: leave it out if the reviewer's approval is enough
              owner-approval:
                when: The review approved the change.
                prompt: Read the diff and the review. Land this change?
                outputs: "'merge' to land it, or 'revise' with what to change."
                x-churn: { openOn: [approve], answers: [merge, revise] }
            to:
              - stage: write
                when: The review asked for changes, or the owner answered 'revise'.
                x-churn: { outcomes: [changes_requested, revise] }
              - stage: merge
                when: The owner answered 'merge'.
                x-churn: { outcomes: [merge] }

          merge:
            worker: foreman
            prompt: Merge the approved branch into the default branch and remove its worktree.
            x-churn:
              action: merge
            to: end
```

Without a gate, the edges of `review` are `changes_requested` back to `write` and `approve` to `merge`.

## Rules that the loader enforces

- The blueprint's `worker` is the foreman, and `end` can be reached from the start stage.
- Every stage's role exists, and is not the curator, lead or driver. Only a merge stage uses the foreman. A merge stage has no checks and no gate.
- Every edge leads to a stage of the lane or to `end`, and no outcome leads to two edges. `needs_input` and `failed` are reserved.
- A gate has one edge for each answer. A word in `openOn` is neither an answer nor the outcome of an edge. A stage has at most one gate.
- With `merge.policy: manual`, only gate answers lead into a merge stage.
- Every check that a stage names is factory-wide or added by this lane.
- An added check that is required, which is the default, is run by a stage of the lane. Otherwise it needs `required: false`.
- An added check may not take a factory-wide name. No check is named `<lane>:<added check>` or `setup-<number>`.
- With `x-churn.layeredChecks.enabled`, each check has a `level` (`station`, `merge` or `full`), and the lane `integration` must stay, built by the role `integration`.

## Roles

Reuse a role first. A new one is `.factory/workers/<name>/worker.md`, with a `description` and a `workerRole` in its front matter and its instructions below. Add one only when the work needs other permissions, another kind of role or lasting instructions. Otherwise a stage `prompt` is enough. Lanes declare no roles of their own, so a change to a shared role changes every lane that uses it.

## Conventions

- Follow the project's names for lanes, stages, checks and prompt files.
- Say in the `goal` what the lane is for and what it is not for: it is how a lane is chosen.
- Keep the factory-wide checks as they are. Every lane's landing needs them.

## Commit order

Put the declaration and the new roles and prompt files that it names in one step, so that no commit has an invalid definition.

## Approval

In a repository, the change lands with the owner's `churn merge`. With a project home, the owner approves it with `churn home approve <repo>`.

## Removal

Open and blocked orders in a removed lane cannot land until it is back. When you remove the last lane, remove the empty `lanes` map too. Leave role and prompt files alone, because others may use them.
