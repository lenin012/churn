# 0111: The Studio owner gate relies on the owner's own look

- Status: proposed
- Date: 2026-12-29
- Supersedes: nothing. It changes [0083](0083-owner-gates-for-reviewed-changes.md) only for the lane `studio-layout`, as said below.
- Related: [0087](0087-author-lane-definitions-through-intake.md), [0098](0098-reserve-adr-numbers-at-hand-in.md)

## Context

The lane `studio-layout` renders each changed screen before its review (`.factory/factory.yaml`, `herdr-app/test/shots.sh`), so a visual approval depends on a second Herdr app. A lane-definition order edits only `.factory/` ([0087](0087-author-lane-definitions-through-intake.md)) and gets no ADR number ([0098](0098-reserve-adr-numbers-at-hand-in.md)), so the order before it prepares the code and writes this record.

## Decision

This takes effect only when the changed lane definition lands.

- The route of `studio-layout` is plan, implement, review, owner gate, merge. No capture is made.
- The reviewer reads the plan, the mockups and the diff, and must state that no screenshots were reviewed.
- At the owner gate, the owner inspects the changed screens in their own Herdr app, or explicitly permits the driver to capture them there for that session.
- A revision returns to `implement`. It needs a new review and a new gate reply, and no render.

The exact replies, the binding of an approval to the reviewed change, every landing check and the manifest support for any lane that records evidence are unchanged.

The change is made in three phases:

1. **Preparation.** The layout check asks for no evidence in a factory that has a layout review prompt and no render prompt, and the tests cover both routes.
2. **Cutover.** A lane-definition order that the owner hands in and merges, with no Studio order under way. It removes the `render` stage and `layout-render.md` together, keeps `layout-review.md`, names `design` on `implement`, rewrites the review and gate prompts, and keeps the `layout-renderer` role file. Before that merge, the owner must run `churn full-check <commit>`, because an ordinary merge would not run the lane test.
3. **Cleanup.** A later order deletes the layout check's temporary branch and its capture and evidence modes, the rest of the capture harness and the renderer role, and updates "The owner look" in `docs/ONBOARDING.md` and the capture sections of `herdr-app/DESIGN.md`. The tests then require the route without a render and the absence of the role. Carried out by the work order `remove-the-studio-capture-harness-and-re`.

## Consequences

A visual change no longer needs a second Herdr app. The costs:

- No stored picture shows what the owner saw.
- Without a manifest, a changed mockup no longer voids an approval.
- A clean rebase over other `herdr-app` changes can keep the approval, although the screen may look different.

## Alternatives considered

- **Keep the second app.** Visual approval stays tied to it.
- **Treat missing evidence as permission.** It would hide a failed capture.
- **A flag or a setting.** It adds a permanent control for a temporary state.
- **All in one order.** A lane-definition order edits only `.factory/` ([0087](0087-author-lane-definitions-through-intake.md)).
