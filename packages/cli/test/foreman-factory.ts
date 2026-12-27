import { worker } from "./env.ts";

export const foremanWorker = `---
description: The foreman of the test factory.
workerRole: foreman
harness:
  type: pi
  model: fake/fake
---
You are the foreman of the test factory.
`;

export const foremanFactory = (extra = ""): Record<string, string> => ({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
${extra}x-churn:
  id: t
  account: personal
  merge:
    target: main
  limits:
    attempts: 2
  checks:
    fixed: { run: "test -e fixed || { echo MISSING-FIXED-FILE; exit 1; }" }
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [fixed] }
      to: end
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("custom"),
});
