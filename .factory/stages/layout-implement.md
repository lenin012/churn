Carry out the plan. Follow `herdr-app/DESIGN.md`, the design record `herdr-app/mods/churn-studio/DESIGN.md` and `churn-studio-brand/tokens.json`. After a review, fix each finding whose line does not start with `note` or `fixed`; after an owner revision, follow each direction.

Write the code and its tests. Set up with exactly `npm ci`, check with exactly `churn check`, which runs the typecheck and the changed unit files, and hand off as soon as the code is written and that check passes. Rules and integration tests run at landing.
