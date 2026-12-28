// The lane that a factory with layered checks must declare (ADR 0085).
import { worker } from "./env.ts";

/** An entry of `x-churn.lanes`. The factory declares the checks `typecheck` and `integration`. */
export const integrationLane = (reviewer = "reviewer") => `    integration:
      goal: Repair the integration tests.
      blueprint:
        worker: foreman
        start: { to: implement }
        stages:
          implement:
            worker: integration
            prompt: Repair.
            x-churn: { checks: [typecheck, integration] }
            to: review
          review:
            worker: ${reviewer}
            prompt: Review.
            to:
              - stage: implement
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: end
                when: Approved.
                x-churn: { outcomes: [approve] }
`;

export const integrationWorker = { ".factory/workers/integration/worker.md": worker("implement") };
