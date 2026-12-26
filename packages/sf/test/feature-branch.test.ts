// Feature enrollment at hand-in: the real pi against a fake model, which only answers the foreman.
import { HOME, makeRepo, PROJECT_STATE_DIR, repo, root, SF_STATE_DIR, sf, TEST_LIMIT_MS, worker } from "./env.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { handInDraft } from "../src/curate.ts";
import { addAnswer, createRequest, finishRequest, openDb } from "../src/db.ts";
import type { FeatureDraft } from "../src/draft.ts";
import { pathsOfRequest } from "../src/state.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanWorker } from "./foreman-factory.ts";

// The typecheck waits while this file exists, and the test check leaves a mark and fails.
const hold = join(root, "hold");
const marker = join(root, "tested");
makeRepo({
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
x-sf:
  id: t
  account: personal
  merge:
    target: main
    policy: auto
  protectedPaths: ["guard-*"]
  limits:
    workers: 4
  checks:
    typecheck: { run: "while test -e ${hold}; do sleep 0.1; done" }
    test: { run: "touch ${marker}; exit 1" }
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
      x-sf: { checks: [typecheck] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-sf: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-sf: { outcomes: [approve] }
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
});
await fakeModel(SF_STATE_DIR!, HOME!);
const options = { skip: withoutPi, timeout: TEST_LIMIT_MS };
const database = join(PROJECT_STATE_DIR, "sf.sqlite");

const rows = (sql: string) => {
  const db = openDb(database);
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};

const slice = (id: string, title: string, after: string[]): FeatureDraft["slices"][number] => ({
  id, title, kind: "feat", change: `Change ${title}.`, outcome: `${title} holds.`,
  proof: { check: "inspect", where: "true", shows: "It works." }, touches: [], adds: [], after,
});

/** A request whose draft is a feature, after a question that the owner answered. */
function drafted(feature: FeatureDraft) {
  const db = openDb(database);
  try {
    const requestId = createRequest(db, { repo, text: "Add a feature." });
    finishRequest(db, requestId, {
      kind: "questions",
      questions: [{ field: "need", question: "Which one?", options: ["a", "b"], default: "a", blocks: true }],
    });
    addAnswer(db, requestId, "The first.");
    finishRequest(db, requestId, { kind: "feature", feature });
    return requestId;
  } finally {
    db.close();
  }
}

const featureOf = (title: string, ...titles: [string, string]): FeatureDraft => ({
  title,
  need: "It is missing.",
  evidence: [],
  decisions: { follows: ["0032"], needs_adr: null },
  assumptions: [{ field: "need", text: "A guess.", kind: "internal" }],
  decided: [{ field: "need", text: "The first." }],
  slices: [slice("s1", titles[0], []), slice("s2", titles[1], ["s1"])],
});

test("an enrolled hand-in stores the feature once, with its slices and brief", options, async () => {
  const feature = featureOf("A reviewed feature", "enrolled-one", "enrolled-two");
  const requestId = drafted(feature);
  const handIn = async () => {
    const db = openDb(database);
    try {
      return await handInDraft(pathsOfRequest(requestId), db, requestId, { enroll: true });
    } finally {
      db.close();
    }
  };
  assert.deepEqual((await handIn()).map((order) => order.orderId), ["t/enrolled-one", "t/enrolled-two"]);

  const stored = () => [
    rows("SELECT request_id, repo, title, target, brief FROM features"),
    rows("SELECT order_id, feature_id, slice_id FROM feature_slices ORDER BY slice_id"),
  ];
  const [features, members] = stored();
  assert.equal(features!.length, 1);
  const { brief, ...made } = features![0]!;
  assert.deepEqual(made, {
    request_id: requestId, repo, title: feature.title, target: `sf-feature/a-reviewed-feature-${requestId.slice(0, 8)}`,
  });
  const { settled, ...rest } = JSON.parse(brief as string);
  assert.deepEqual(rest, {
    need: feature.need,
    decisions: feature.decisions,
    assumptions: feature.assumptions,
    slices: feature.slices.map(({ id, title, change, outcome, proof, after }) => ({ id, title, change, outcome, proof, after })),
  });
  assert.equal(settled.length, 1);
  for (const part of ['"text": "The first."', "1. Which one?", "\n\nThe first."]) assert.ok(settled[0].includes(part), part);
  assert.deepEqual(members, [
    { order_id: "t/enrolled-one", feature_id: requestId, slice_id: "s1" },
    { order_id: "t/enrolled-two", feature_id: requestId, slice_id: "s2" },
  ]);

  assert.deepEqual(await handIn(), []);
  assert.deepEqual(stored(), [features, members]);
});

test("the live hand-in stores no feature", options, () => {
  const requestId = drafted(featureOf("A live feature", "live-one", "live-two"));
  const result = sf(["curate", "hand-in", requestId]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).orders.length, 2);
  assert.deepEqual(rows(`SELECT * FROM features WHERE request_id = '${requestId}'`), []);
  assert.deepEqual(rows(`SELECT * FROM feature_slices WHERE feature_id = '${requestId}'`), []);
});
