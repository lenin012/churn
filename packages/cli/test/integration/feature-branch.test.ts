// Feature enrollment at hand-in: the stand-in foreman against a fake model, which answers only it.
import { git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, until, worker } from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync,readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { handInDraft } from "../../src/curate.ts";
import { addAnswer, createRequest, finishRequest, openDb, setMerged } from "../../src/db.ts";
import { wakeDetached } from "../../src/detach.ts";
import type { FeatureDraft } from "../../src/draft.ts";
import { pathsOfRequest } from "../../src/state.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { interruptPush } from "../git-fault.ts";

// The typecheck waits while this file exists, and the test check leaves a mark and fails. No stage runs the test check:
// it makes the factory a full gate, under which every other landing would run it.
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
x-churn:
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
    test: { run: "touch ${marker}; exit 1", required: false, workerDefault: false }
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
      x-churn: { checks: [typecheck] }
      to: review
    review:
      worker: reviewer
      prompt: Review.
      to:
        - stage: work
          when: Changes.
          x-churn: { outcomes: [changes_requested] }
        - stage: end
          when: Approved.
          x-churn: { outcomes: [approve] }
    verify:
      worker: verifier
      prompt: Verify.
      x-churn: { checks: [typecheck] }
      to: end
`,
  ".factory/workers/verifier/worker.md": worker("verify"),
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/planner/worker.md": worker("spec"),
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
});
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };
const database = join(PROJECT_STATE_DIR, "churn.sqlite");

const rows = (sql: string) => {
  const db = openDb(database);
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};

// A spike, so that the feature keeps its slice orders and landing order, as one handed in before ADR 0063 did.
const slice = (id: string, title: string, after: string[]): FeatureDraft["slices"][number] => ({
  id, title, kind: "spike", change: `Change ${title}.`, outcome: `${title} holds.`,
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
  const landing = "t/land-a-reviewed-feature";
  const orders = await enroll(requestId);
  assert.deepEqual(orders.map((order) => order.orderId), ["t/enrolled-one", "t/enrolled-two", landing]);
  assert.equal(orders.at(-1)!.waits, true);

  const stored = () => [
    rows("SELECT request_id, repo, title, target, brief, landing_order_id FROM features"),
    rows("SELECT order_id, feature_id, slice_id FROM feature_slices ORDER BY slice_id"),
    rows(`SELECT depends_on, reason FROM order_dependencies WHERE order_id = '${landing}' ORDER BY depends_on`),
    rows(`SELECT n, role, brief, checks FROM tasks WHERE order_id = '${landing}'`),
    rows(`SELECT n, event_id FROM queued_starts WHERE order_id = '${landing}'`),
  ];
  const first = stored();
  const [features, members, waits, tasks, queued] = first;
  assert.equal(features!.length, 1);
  const { brief, ...made } = features![0]!;
  const target = `churn-feature/a-reviewed-feature-${requestId.slice(0, 8)}`;
  assert.deepEqual(made, { request_id: requestId, repo, title: feature.title, target, landing_order_id: landing });
  assert.deepEqual(waits, [{ depends_on: "t/enrolled-one", reason: null }, { depends_on: "t/enrolled-two", reason: null }]);
  assert.deepEqual(tasks!.map(({ n, role, checks }) => ({ n, role, checks })), [
    { n: 1, role: "verifier", checks: '["typecheck"]' },
  ]);
  for (const part of [feature.need, "enrolled-two holds.", "It works.", "The first.", "Do not weaken, skip, or delete"]) {
    assert.ok((tasks![0]!.brief as string).includes(part), part);
  }
  const [input] = rows(`SELECT event_id FROM events WHERE order_id = '${landing}' ORDER BY rowid`);
  assert.deepEqual(queued, [{ n: 1, event_id: input!.event_id }]);
  const [{ title, goal }] = rows(`SELECT title, goal FROM orders WHERE order_id = '${landing}'`) as [
    { title: string; goal: string },
  ];
  assert.equal(title, `Land ${feature.title}`);
  for (const part of [target, feature.need]) assert.ok(goal.includes(part), part);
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

  assert.deepEqual(await enroll(requestId), []);
  assert.deepEqual(stored(), first);
});

/** A foreman that starts an implementer on a new work order, and then does nothing more. */
const implement = (slug: string) => (prompt: string): Call[] => {
  const brief = `Do it.\n\nstub:\nwrite ${slug} yes\nsay Did it.\\nCOMMIT: feat: write ${slug}\\nOUTCOME: done`;
  return prompt.includes("a new work order")
    ? [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]]
    : [];
};

const enroll = async (requestId: string) => {
  const db = openDb(database);
  try {
    return await handInDraft(pathsOfRequest(requestId), db, requestId);
  } finally {
    db.close();
  }
};

const attemptsOf = (slug: string) =>
  rows(`SELECT result, base_commit FROM attempts WHERE order_id = 't/${slug}' ORDER BY rowid`);
const orderOf = (slug: string) => rows(`SELECT state, reason FROM orders WHERE order_id = 't/${slug}'`)[0]!;

/** Waits until each order's first attempt has a base commit. Says why if an order stops first, or the wait times out. */
async function bothStarted(slugs: string[]) {
  try {
    await until(() => {
      for (const slug of slugs) assert.equal(orderOf(slug).state, "open", `${slug} left open`);
      return slugs.every((slug) => attemptsOf(slug)[0]?.base_commit);
    }, "both independent slices to start");
  } catch (error) {
    const why = slugs.map((slug) => {
      const log = join(PROJECT_STATE_DIR, "orders", slug, "wake.log");
      return [
        `${slug}: ${JSON.stringify(orderOf(slug))}`,
        JSON.stringify(rows(`SELECT result, summary FROM attempts WHERE order_id = 't/${slug}' ORDER BY rowid`)),
        existsSync(log) ? readFileSync(log, "utf8") : "no wake.log",
      ].join("\n");
    });
    throw new Error(`${(error as Error).message}\n${why.join("\n")}`, { cause: error });
  }
}

test("independent slices run together from one base on the feature branch", options, async () => {
  const slugs = ["pair-one", "pair-two", "pair-three"];
  for (const slug of slugs) model.scripts[slug] = implement(slug);
  const feature = featureOf("A paired feature", "pair-one", "pair-two");
  feature.slices = [slice("s1", "pair-one", []), slice("s2", "pair-two", []), slice("s3", "pair-three", ["s1"])];
  const requestId = drafted(feature);
  const target = `churn-feature/a-paired-feature-${requestId.slice(0, 8)}`;
  const main = git(repo, "rev-parse", "main");
  writeFileSync(hold, "");
  try {
    await enroll(requestId);
    await bothStarted(["pair-one", "pair-two"]);
    for (const slug of ["pair-one", "pair-two"]) {
      // The task runs until its check ends. The attempt's result is set as soon as the agent exits.
      const running = rows(
        `SELECT tasks.state, base_commit FROM attempts JOIN tasks USING (task_id) WHERE attempts.order_id = 't/${slug}'`,
      );
      assert.deepEqual(running, [{ state: "running", base_commit: main }]);
    }
    assert.deepEqual(attemptsOf("pair-three"), []);
    assert.deepEqual(rows(`SELECT base_commit FROM features WHERE request_id = '${requestId}'`), [{ base_commit: main }]);
    assert.equal(git(repo, "rev-parse", target), main);
    assert.equal(git(repo, "rev-parse", "main"), main);
  } finally {
    rmSync(hold);
  }
  for (const slug of ["pair-one", "pair-two"]) {
    await until(() => orderOf(slug).state === "blocked", `${slug} to settle`);
  }

  // As if the first slice had landed, and its branch had then been lost.
  git(repo, "update-ref", "-d", `refs/heads/${target}`);
  const db = openDb(database);
  try {
    setMerged(db, "t/pair-one", main);
  } finally {
    db.close();
  }
  wakeDetached(pathsOfRequest(requestId), { orderId: "t/pair-three", slug: "pair-three" });
  await until(() => orderOf("pair-three").state === "blocked", "the dependent to be refused");
  assert.match(orderOf("pair-three").reason as string, /is missing after a slice landed/);
  assert.equal(spawnSync("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `refs/heads/${target}`]).status, 1);
});

test("a feature branch that does not hold its base starts no slice", options, async () => {
  model.scripts["astray-one"] = implement("astray-one");
  const requestId = drafted(featureOf("An astray feature", "astray-one", "astray-two"));
  const target = `churn-feature/an-astray-feature-${requestId.slice(0, 8)}`;
  const unrelated = git(repo, "commit-tree", "main^{tree}", "-m", "unrelated");
  git(repo, "update-ref", `refs/heads/${target}`, unrelated);
  await enroll(requestId);
  await until(() => orderOf("astray-one").state === "blocked", "the slice to be refused");
  assert.match(orderOf("astray-one").reason as string, /does not hold its base commit/);
  assert.equal(git(repo, "rev-parse", target), unrelated);
});

/** A foreman that has a slice implemented, reviewed, and merged. */
const deliver = (slug: string) => (prompt: string): Call[] => {
  if (prompt.includes("The review approved the change.")) return [["merge", {}]];
  if (!prompt.includes("(implementer) ended.")) return implement(slug)(prompt);
  const brief = "Review it.\n\nstub:\nsay OUTCOME: approve";
  return [["add_task", { role: "reviewer", brief }], ["start_attempt", { task: 2 }]];
};

test("reviewed slices land on the feature branch, and a dependent builds on them", options, async () => {
  const slugs = ["land-a", "land-b", "land-c"];
  for (const slug of slugs) model.scripts[slug] = deliver(slug);
  const feature = featureOf("A landed feature", "land-a", "land-b");
  feature.slices = [slice("s1", "land-a", []), slice("s2", "land-b", []), slice("s3", "land-c", ["s1", "s2"])];
  const requestId = drafted(feature);
  const target = `churn-feature/a-landed-feature-${requestId.slice(0, 8)}`;
  const main = git(repo, "rev-parse", "main");
  await enroll(requestId);
  for (const slug of slugs) {
    await until(() => orderOf(slug).state !== "open", `${slug} to settle`);
    assert.deepEqual(orderOf(slug), { state: "merged", reason: null });
  }
  await until(() => !rows("SELECT * FROM merges").length, "the clean-up of the last landing");
  // With every slice merged, the order that lands the feature starts its first task.
  await until(() => attemptsOf("land-a-landed-feature").length, "the verifier to start");

  const attempts = rows("SELECT attempt_id, base_commit FROM attempts WHERE order_id = 't/land-c' ORDER BY rowid");
  const [implemented, reviewed] = attempts.map((row) => ({ id: row.attempt_id as string, base: row.base_commit as string }));
  for (const file of ["land-a", "land-b"]) assert.equal(git(repo, "show", `${implemented!.base}:${file}`), "yes");

  const brief = readFileSync(join(pathsOfRequest(requestId).attempt(reviewed!.id), "brief.md"), "utf8");
  assert.ok(brief.includes(`against \`${target}\``), brief);
  assert.deepEqual(brief.match(/^diff --git .*$/gm), ["diff --git a/land-c b/land-c"]);

  const [{ merged_commit }] = rows("SELECT merged_commit FROM orders WHERE order_id = 't/land-c'") as [{ merged_commit: string }];
  assert.equal(git(repo, "rev-parse", target), merged_commit);
  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(rows("SELECT * FROM sqlite_sequence WHERE name = 'test_line'"), []);
  for (const slug of slugs) {
    assert.equal(existsSync(`${repo}.churn-${slug}`), false, slug);
    assert.equal(git(repo, "for-each-ref", `refs/heads/churn/${slug}`), "", slug);
  }
});

const review: Call[] = [
  ["add_task", { role: "reviewer", brief: "Review it.\n\nstub:\nsay OUTCOME: approve" }],
];

/** Enrolls a feature of two slices. Returns what the tests check it against. */
async function enrolled(title: string, slices: FeatureDraft["slices"]) {
  const feature = featureOf(title, slices[0]!.title, slices[1]!.title);
  feature.slices = slices;
  const requestId = drafted(feature);
  const target = `churn-feature/${title.toLowerCase().replaceAll(" ", "-")}-${requestId.slice(0, 8)}`;
  const main = git(repo, "rev-parse", "main");
  await enroll(requestId);
  return { requestId, target, main };
}

const landingsEnded = () => until(() => !rows("SELECT * FROM merges").length, "the merges to end");
const mergedCommit = (slug: string) =>
  rows(`SELECT merged_commit FROM orders WHERE order_id = 't/${slug}'`)[0]!.merged_commit as string;
const refExists = (ref: string) => spawnSync("git", ["-C", repo, "rev-parse", "--verify", "--quiet", ref]).status === 0;

function say(slug: string, text: string) {
  const file = join(root, `${slug}.say`);
  writeFileSync(file, `${text}\n`);
  const result = churn(["say", `t/${slug}`, "--text-file", file]);
  assert.equal(result.status, 0, result.stderr);
}

test("a conflicting slice is resolved against the feature branch, and lands only after a new review", options, async () => {
  const slugs = ["clash-one", "clash-two"];
  const conflicted = new Set<string>();
  const work = (n: number, text: string): Call[] => [
    ["add_task", { role: "implementer", brief: `Do it.\n\nstub:\nwrite clash ${text}\nsay Did it.\\nCOMMIT: feat: write clash ${text}\\nOUTCOME: done` }],
    ["start_attempt", { task: n }],
  ];
  for (const slug of slugs) {
    model.scripts[slug] = (prompt): Call[] => {
      if (prompt.includes("a new work order")) return work(1, slug);
      if (prompt.includes("Event: the merge failed")) {
        conflicted.add(slug);
        return work(3, "both");
      }
      if (prompt.includes("The review approved the change.")) return [["merge", {}]];
      if (prompt.includes("the owner says")) return [...review, ["start_attempt", { task: 4 }]];
      if (prompt.includes("(implementer) ended.") && !conflicted.has(slug)) return [...review, ["start_attempt", { task: 2 }]];
      return [];
    };
  }

  // Both start from one base, before either can land.
  writeFileSync(hold, "");
  let made: Awaited<ReturnType<typeof enrolled>>;
  try {
    made = await enrolled("A clashing feature", [slice("s1", "clash-one", []), slice("s2", "clash-two", [])]);
    await until(() => slugs.every((slug) => attemptsOf(slug)[0]?.base_commit), "both slices to start");
  } finally {
    rmSync(hold);
  }
  const { requestId, target, main } = made;
  await until(
    () => slugs.some((slug) => orderOf(slug).state === "merged") && slugs.some((slug) => orderOf(slug).state === "blocked"),
    "one slice to land and the other to be resolved",
  );
  await landingsEnded();
  const [loser] = slugs.filter((slug) => orderOf(slug).state === "blocked") as [string];
  const [winner] = slugs.filter((slug) => slug !== loser) as [string];
  assert.deepEqual([...conflicted], [loser]);
  assert.deepEqual(
    rows(`SELECT payload FROM events WHERE order_id = 't/${loser}' AND kind = 'merge_failed'`)
      .map((row) => JSON.parse(row.payload as string)),
    [{ cause: "conflict", files: ["clash"] }],
  );
  const [{ attempt_id }] = rows(
    `SELECT attempt_id FROM attempts WHERE order_id = 't/${loser}' ORDER BY rowid LIMIT 1 OFFSET 2`,
  ) as [{ attempt_id: string }];
  const brief = readFileSync(join(pathsOfRequest(requestId).attempt(attempt_id), "brief.md"), "utf8");
  assert.ok(brief.includes(`## Resolve the conflict first\n\nThe branch \`${target}\``), brief);
  assert.match(brief, /\n- clash\n/);

  const landed = git(repo, "rev-parse", target);
  assert.equal(landed, mergedCommit(winner));
  const refused = churn(["merge", `t/${loser}`]);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /a task ran after the latest review/);
  assert.equal(git(repo, "rev-parse", target), landed);

  say(loser, "Review the resolution.");
  await until(() => orderOf(loser).state === "merged", "the resolution to land");
  await landingsEnded();
  assert.equal(attemptsOf(loser).length, 4);
  assert.equal(git(repo, "rev-parse", target), mergedCommit(loser));
  assert.equal(git(repo, "show", `${target}:clash`), "both");
  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.equal(existsSync(marker), false);
});

test("a factory without a verify stage enrolls no feature", options, () => {
  const file = join(repo, ".factory/factory.yaml");
  const withVerify = readFileSync(file, "utf8");
  const requestId = drafted(featureOf("A live feature", "live-one", "live-two"));
  writeFileSync(file, withVerify.slice(0, withVerify.indexOf("    verify:\n")));
  try {
    const result = churn(["curate", "hand-in", requestId]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).orders.length, 2);
  } finally {
    writeFileSync(file, withVerify);
  }
  assert.deepEqual(rows(`SELECT * FROM features WHERE request_id = '${requestId}'`), []);
  assert.deepEqual(rows(`SELECT * FROM feature_slices WHERE feature_id = '${requestId}'`), []);
});

test("the foreman may not land a protected path on the feature branch, and the owner may", options, async () => {
  model.scripts["guard-a"] = deliver("guard-a");
  const { target, main } = await enrolled("A guarded feature", [
    slice("s1", "guard-a", []), slice("s2", "behind-guard", ["s1"]),
  ]);
  await until(() => orderOf("guard-a").state === "blocked", "the protected slice to be blocked");
  await landingsEnded();
  assert.equal(orderOf("guard-a").reason, "merge: changes protected paths guard-a; only the owner merges it");
  assert.equal(git(repo, "rev-parse", target), main);

  const result = churn(["merge", "t/guard-a"]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => orderOf("guard-a").state === "merged", "the owner's merge");
  await landingsEnded();
  assert.equal(git(repo, "rev-parse", target), mergedCommit("guard-a"));
  assert.equal(git(repo, "show", `${target}:guard-a`), "yes");
  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.equal(existsSync(marker), false);
});

test("a merge killed after the feature branch moves is recorded once by reconcile", options, async () => {
  const slug = "replay-a";
  // The foreman leaves the merge to the owner, so that the merge can be interrupted.
  const delivered = deliver(slug);
  model.scripts[slug] = (prompt) => (prompt.includes("The review approved the change.") ? [] : delivered(prompt));
  const { target, main } = await enrolled("A replayed feature", [slice("s1", slug, []), slice("s2", "replay-b", ["s1"])]);
  // An approved order stays open until it is merged.
  const settled = `SELECT 1 FROM events WHERE order_id = 't/${slug}' AND kind = 'attempt_ended' AND settled_at IS NOT NULL`;
  await until(() => rows(settled).length === 2, "the reviewed slice to wait");
  const tip = git(repo, "rev-parse", `churn/${slug}`);

  await interruptPush(slug, { target, moment: "after" });
  assert.equal(git(repo, "rev-parse", target), tip);
  assert.equal(orderOf(slug).state, "open");

  const reconciled = churn(["reconcile"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);
  await until(() => orderOf(slug).state === "merged", "the merge to be recorded");
  await landingsEnded();
  assert.equal(mergedCommit(slug), tip);
  assert.equal(git(repo, "rev-parse", target), tip);
  assert.equal(attemptsOf(slug).length, 2);
  assert.deepEqual(
    rows(`SELECT name FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = 't/${slug}'`),
    [{ name: "order.merged" }],
  );
  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.equal(existsSync(marker), false);
});

test("a feature branch deleted after a slice landed is not made again", options, async () => {
  model.scripts["cut-a"] = deliver("cut-a");
  const start = implement("cut-b");
  // Its work starts only when the owner asks, after the branch is gone.
  model.scripts["cut-b"] = (prompt) => (prompt.includes("the owner says") ? start("a new work order") : []);
  const { target, main } = await enrolled("A cut feature", [slice("s1", "cut-a", []), slice("s2", "cut-b", [])]);
  await until(() => orderOf("cut-a").state === "merged" && orderOf("cut-b").state === "blocked", "one slice to land");
  await landingsEnded();

  git(repo, "update-ref", "-d", `refs/heads/${target}`);
  say("cut-b", "Start it.");
  await until(
    () => /is missing after a slice landed/.test((orderOf("cut-b").reason as string | null) ?? ""),
    "the next start to be refused",
  );
  assert.equal(orderOf("cut-b").state, "blocked");
  assert.equal(refExists(`refs/heads/${target}`), false);
  assert.equal(git(repo, "rev-parse", "main"), main);
  assert.equal(existsSync(marker), false);
});

