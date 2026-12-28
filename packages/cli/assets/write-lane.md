# How to write a lane

A lane is a named route of work in `x-churn.lanes.<id>` of `factory.yaml`, with its own blueprint and, if it needs them, its own checks. The id is lower-case letters, digits and hyphens, and starts with a letter.

## Which tree to edit

- A factory in the repository: its `.factory/`.
- A factory in a project home: the home's `.factory/`. A worker on an order for the home edits the copy `.churn-home/.factory/`, never a `.factory/` of the code.

## Examples

Each block goes in `.factory/factory.yaml`; a factory with both has them under one `x-churn.lanes`. Both use the roles `foreman`, `planner`, `implementer` and `reviewer` and the factory-wide check `typecheck`. The first also uses the prompt files `stages/plan.md` and `stages/review.md`. These stand for your project's own. Everything else that an example needs is shown with it.

### Documentation work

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

### A web UI change

The reviewer and the owner see a screenshot of each changed screen beside its reference before the change lands. A reference is the screen's mockup or, when there is none, a Markdown file of the project that describes the expected screen.

```yaml
x-churn:
  lanes:
    web-ui:
      goal: >-
        Change how a screen of the web app looks. The owner looks at each changed screen before it lands. Not for a
        change that no screen shows.
      blueprint:
        worker: foreman
        start:
          to: plan
        stages:
          plan:
            worker: planner
            inputs: The request.
            outputs: A numbered plan, with one screens block that lists each changed screen.
            prompt:
              file: stages/ui-plan.md
            to: implement

          implement:
            worker: implementer
            inputs: The plan, and any failed check, review findings or directions of the owner.
            outputs: A short summary of what changed and why.
            prompt: >-
              Carry out the plan. If this is a later attempt, fix each finding that is not labelled `note` and follow
              each direction of the owner. Add no screenshot to the change.
            x-churn:
              checks: [typecheck]
            to:
              - stage: render
                when: After any implementation, also a fix or a revision. Render, then review.
                x-churn: { outcomes: [done] }

          render:
            worker: ui-renderer
            inputs: The plan, and the evidence directory.
            outputs: The captured screens, and any that are blank or wrong.
            prompt:
              file: stages/ui-render.md
            to:
              - stage: review
                when: The screens were captured from the current code.
                x-churn: { outcomes: [done] }

          review:
            worker: reviewer
            inputs: The plan, the diff, and each screenshot with its reference.
            outputs: Findings, each with a file and line, or a screen and region.
            prompt:
              file: stages/ui-review.md
            gates:
              owner-look:
                when: The review approved the diff and every screen.
                prompt: >-
                  Compare each screenshot with the file under "mockup". If that is a Markdown file, it describes the
                  expected screen. Land this change?
                outputs: "'merge' to land it, or 'revise' with what to change."
                x-churn: { openOn: [approve], answers: [merge, revise] }
            to:
              - stage: implement
                when: The review asked for changes, or the owner answered 'revise'. Then render, then review.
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

The renderer is a new role, because it needs one command that no other role has. It cannot edit, and `unlisted: deny` refuses every command that is not listed. Do not widen the rule to `node *`, `npm *` or `npx *`: each runs anything. Churn itself adds only `churn check`.

`.factory/workers/ui-renderer/worker.md`:

````markdown
---
description: Captures the planned screens of the web app and looks at them. Changes no code.
workerRole: custom
x-churn:
  limits: { minutes: 30 }
  permissions:
    access: read
    unlisted: deny
    allow:
      - Read
      - Grep
      - Glob
      - "Bash(node scripts/capture-ui.mjs *)"
---
You capture screens of the web app and report what they show. You never edit code, install anything or start the app yourself. `scripts/capture-ui.mjs` is your only command.
````

`.factory/stages/ui-plan.md`:

````markdown
Plan the change. For each step give the files to change and how to check it.

List every changed screen in exactly one block of this form, with one entry for each viewport that matters:

```screens
[
  {
    "name": "settings",
    "route": "/settings",
    "viewport": { "width": 1280, "height": 800 },
    "reference": "design/settings.png"
  },
  {
    "name": "settings-narrow",
    "route": "/settings",
    "viewport": { "width": 390, "height": 844 },
    "reference": "docs/screens/settings-narrow.md"
  }
]
```

- `name` is unique, in lower-case letters, digits and hyphens. It names the screenshot.
- `route` starts with `/` and is where the screen ends up, after any redirect.
- `reference` is a path from the repository root: the mockup or, when there is none, a Markdown file that describes the expected screen by region. If that file does not exist yet, give its whole text in a step of the plan.

If you cannot tell what a screen must look like, end with `needs_input`.
````

`.factory/stages/ui-render.md`:

````markdown
Run exactly this command once, from the root of the worktree, with no prefix, pipe or redirect:

`node scripts/capture-ui.mjs <plan> <evidence directory>`

`<plan>` is the path of the `attempt-result.json` of the stage `plan`, under "Reports of earlier stages". `<evidence directory>` is the path after "Evidence directory:" in this brief. Put each path in place of its name, quoted for the shell.

If it fails, report `failed` with its error. Otherwise open each screenshot that `manifest.json` in the evidence directory lists, and report any that is blank or wrong.
````

`.factory/stages/ui-review.md`:

````markdown
Read the whole diff. Then read `manifest.json` in the evidence directory of this brief, and compare it with the `screens` block of the plan. Open both files of every pair: `file` is in the evidence directory, and `reference` is in the worktree.

- Compare a screenshot with a mockup by region. Compare it with a Markdown reference statement by statement.
- These are required findings: no manifest; a planned screen that is missing or has another reference; a screenshot that is blank, shows another screen, or differs from what its reference or the plan asks for.
- A reference that this change adds or edits must say what the plan says. A change to `scripts/capture-ui.mjs` that the plan does not ask for is a required finding.

Name the screen and the region of each visual finding, and the file and line of any other. Compare every pair again on a repeat review, because the screens were rendered again. Report `approve` only if no required finding remains, else `changes_requested`.
````

**The owner's look.** Only an `approve` opens the gate. The order is then blocked, and its reason lists the same pairs that the reviewer compared, with absolute paths. The line `mockup:` holds the reference, so it can name a Markdown file: read it and check the screenshot against what it says. If the reason says "No evidence was recorded.", do not answer `merge`.

Write the reply in a file and send it with `churn say <order id> --text-file <file>`. Copy the code from the reason. To land the change, the file is exactly:

```text
merge <code>
```

To send it back, the first line is exactly `revise <code>`, and your directions are on the lines below, which are required:

```text
revise <code>
The Save button must stay visible at 390 px.
```

Any other reply approves nothing. After `revise`, and after a review that asks for changes, the work returns to `implement`, and then needs a new render and a new review. The next look has a new code.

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
