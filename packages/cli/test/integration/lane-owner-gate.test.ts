// An owner gate (ADR 0083): its records and refusals on the database, then the real hc, wt and git with a fake model and
// stub workers.
// First, because it sets the environment of the whole file.
import {
  CHURN_STATE_DIR, churn, git, HOME, makeRepo, repo, root as envRoot, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { FactoryDefinition } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { handInDraft } from "../../src/curate.ts";
import { readFloor } from "../../src/dashboard-data.ts";
import {
  addInput, addMerge, addReviewedTask, addTask, createOrder, createRequest, type Db, finishRequest, holdOrder,
  mergeRefusal, once, openDb, openOwnerGate, orderById, pendingOwnerGate, releaseOrder, reopenDelegated, retireTask,
  settleEvent,
} from "../../src/db.ts";
import type { FeatureDraft } from "../../src/draft.ts";
import { gateCode, gateReason, ownerGate, parseAnswer, readEvidence } from "../../src/owner-gate.ts";
import { reviewRole } from "../../src/review.ts";
import { pathsOfRequest } from "../../src/state.ts";
import { fakeModel } from "../fake.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { mergeRow, orderState, waking } from "../wait-state.ts";

const failing = join(envRoot, "fail");
/** `ui` has an owner gate, and `plain` is the same route without one. */
const lane = (id: string, judge: string, rest: string) => `    ${id}:
      goal: Change the ${id}.
      checks:
        ${id}-shot: { run: "true" }
      blueprint:
        worker: foreman
        start: { to: build }
        stages:
          build: { worker: implementer, prompt: Build it., x-churn: { checks: [${id}-shot] }, to: judge }
          judge:
            worker: reviewer
            prompt: Review.
${judge}${rest}`;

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
  limits:
    attempts: 5
  checks:
    fixed: { run: "test ! -e ${failing}" }
  lanes:
${lane("ui", `            gates:
              look:
                prompt: Compare each screenshot with its mockup.
                outputs: ship, or redo with directions.
                x-churn: { openOn: [approve], answers: [ship, redo] }
`, `            to:
              - { stage: build, when: Changes., x-churn: { outcomes: [changes_requested, redo] } }
              - { stage: land, when: Shipped., x-churn: { outcomes: [ship] } }
          land: { worker: foreman, prompt: Land it., x-churn: { action: merge }, to: end }
`)}${lane("plain", "", `            to:
              - { stage: build, when: Changes., x-churn: { outcomes: [changes_requested] } }
              - { stage: end, when: Approved., x-churn: { outcomes: [approve] } }
`)}blueprint:
  worker: foreman
  start: { to: work }
  stages:
    work: { worker: implementer, prompt: Do the work., x-churn: { checks: [fixed] }, to: end }
`,
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/implementer/worker.md": worker("custom"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  "mockup.png": "mock\n",
});
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };
const paths = statePaths(process.env, "t");

function using<T>(run: (db: Db) => T): T {
  mkdirSync(join(paths.db, ".."), { recursive: true });
  const db = openDb(paths.db);
  try {
    return run(db);
  } finally {
    db.close();
  }
}
const rows = (sql: string, ...values: string[]) =>
  using((db) => db.prepare(sql).all(...values).map((row) => ({ ...row }) as Record<string, any>));
const codes = (slug: string) =>
  rows("SELECT code FROM owner_gates WHERE order_id = ? ORDER BY rowid", `t/${slug}`).map((row) => row.code as string);
const briefs = (slug: string, role: string) =>
  rows("SELECT run_dir FROM attempts WHERE order_id = ? AND attempt_id LIKE ? ORDER BY rowid", `t/${slug}`, `%/${role}/%`)
    .map((row) => readFileSync(join(row.run_dir, "brief.md"), "utf8"));
const settled = (slug: string) =>
  until(
    () => orderState(`t/${slug}`) !== "open" && !mergeRow(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to come to rest`,
  );

const shot = (slug: string) => join(paths.order(slug), "evidence", "home.png");

/** A foreman that runs a worker, then a review, and again after the owner's revision. */
function script(slug: string, atApproval: "merge" | "nothing" = "nothing") {
  let tasks = 0;
  const run = (role: string, lines: string) => {
    const brief = `# ${role}\n\nstub:\n${lines}\n`;
    return [["add_task", { role, brief }], ["start_attempt", { task: ++tasks }]] as [string, object][];
  };
  const build = () => run("implementer", `write screen-${slug}-${tasks} yes\nsay Built.\\nCOMMIT: feat: add screen\\nOUTCOME: done`);
  model.scripts[slug] = (prompt) => {
    if (prompt.includes("a new work order") || prompt.includes('the owner answered "redo"')) return build();
    if (prompt.includes("(implementer) ended.")) return run("reviewer", "say Fine.\\nOUTCOME: approve");
    if (prompt.includes("(reviewer) ended.") && atApproval === "merge") return [["merge", {}]];
    return [];
  };
}

/** Writes the evidence, runs the order to the end of its review, and waits until it rests. */
async function reviewed(slug: string, named = "ui", atApproval?: "merge") {
  mkdirSync(join(shot(slug), ".."), { recursive: true });
  writeFileSync(shot(slug), "shot\n");
  writeFileSync(join(shot(slug), "..", "manifest.json"),
    JSON.stringify({ items: [{ name: "Home", file: "home.png", reference: "mockup.png" }] }));
  script(slug, atApproval);
  using((db) =>
    createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", lane: named,
    }));
  assert.equal(churn(["wake", `t/${slug}`]).status, 0);
  await settled(slug);
}

function say(slug: string, text: string) {
  const file = join(envRoot, "reply.txt");
  writeFileSync(file, text);
  return churn(["say", `t/${slug}`, "--text-file", file]);
}

/** Approves without the wake that would merge. */
const approveOnly = (slug: string) =>
  using((db) => settleEvent(db, addInput(db, `t/${slug}`, `ship ${codes(slug).at(-1)}`)));

function commitIn(dir: string, file: string, text: string) {
  writeFileSync(join(dir, file), text);
  git(dir, "add", file);
  git(dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", file);
}

async function merge(slug: string) {
  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await settled(slug);
  return orderState(`t/${slug}`);
}

const whyFailed = (slug: string) =>
  JSON.parse(rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'merge_failed' ORDER BY rowid DESC",
    `t/${slug}`)[0]!.payload).why as string;

test("a review that approves shows the owner each pair and the reply, and nothing merges", options, async () => {
  await reviewed("shown");
  const [code] = codes("shown");
  const parts = [
    shot("shown"), join(`${repo}.churn-shown`, "mockup.png"), `ship ${code}`, `redo ${code}`,
    "churn say t/shown --text-file <file>",
  ];
  const roster = JSON.parse(churn(["roster", "--json"]).stdout).repos[0].orders
    .find((o: { slug: string }) => o.slug === "shown");
  const need = (await readFloor()).needs.find((found) => found.id === "t/shown")!;
  for (const part of parts) {
    assert.ok(roster.reason.includes(part), part);
    assert.ok(need.reason.includes(part), part);
  }
  assert.equal(roster.ownerAction.kind, "reply");

  const refused = churn(["merge", "t/shown"]);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /owner gate/);
  assert.ok(using((db) => mergeRefusal(db, "t/shown", "foreman", true, { gate: true })));
  assert.match(model.prompts.shown![0]!, /Never ask for that merge yourself/);
});

test("a revision reaches the implementer with the directions, and the old code is refused", options, async () => {
  await reviewed("redone");
  const [old] = codes("redone");
  assert.equal(say("redone", `redo ${old}\nMove the button.`).status, 0);
  await until(() => codes("redone").length === 2, "the second gate");
  await settled("redone");

  const directions = "## The owner's directions\n\nMove the button.";
  const [first, second] = briefs("redone", "implementer");
  assert.ok(!first!.includes(directions));
  assert.ok(second!.includes(directions), second);
  assert.ok(briefs("redone", "reviewer").every((brief) => !brief.includes(directions)));
  assert.ok(model.prompts.redone!.some((prompt) => prompt.includes('which leads to stage "build"')));

  const refused = say("redone", `ship ${old}`);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, new RegExp(`ship ${codes("redone")[1]}`));
});

test("an approval lands the order only after every check passes", options, async () => {
  await reviewed("checked");
  const target = git(repo, "rev-parse", "main");
  writeFileSync(failing, "");
  assert.equal(say("checked", `ship ${codes("checked")[0]}`).status, 0);
  await until(() => rows("SELECT 1 FROM events WHERE order_id = 't/checked' AND kind = 'merge_failed'").length,
    "the merge to fail");
  await settled("checked");
  assert.equal(orderState("t/checked"), "blocked");
  assert.equal(git(repo, "rev-parse", "main"), target);

  rmSync(failing);
  assert.equal(await merge("checked"), "merged");
});

test("under a manual policy an approval leaves the owner's merge, which names the commit", options, async () => {
  await reviewed("manual");
  const file = join(repo, ".factory/factory.yaml");
  const factory = readFileSync(file, "utf8");
  writeFileSync(file, factory.replace("policy: auto", "policy: manual"));
  try {
    assert.equal(say("manual", `ship ${codes("manual")[0]}`).status, 0);
    await settled("manual");
    const shown = JSON.parse(churn(["roster", "--json"]).stdout).repos[0].orders
      .find((o: { slug: string }) => o.slug === "manual");
    assert.deepEqual(shown.ownerAction, { kind: "merge", protectedPaths: [] });
    const head = git(repo, "rev-parse", "churn/manual").slice(0, 7);
    assert.ok(shown.reason.includes(`Read the change at commit \`${head}\` with `), shown.reason);
  } finally {
    writeFileSync(file, factory);
  }
});

test("changed evidence, mockup or commits stop the landing, and a clean rebase does not", options, async () => {
  await reviewed("edited");
  approveOnly("edited");
  const worktree = `${repo}.churn-edited`;
  const target = () => git(repo, "rev-parse", "main");

  writeFileSync(shot("edited"), "another shot\n");
  let before = target();
  assert.equal(await merge("edited"), "blocked");
  assert.match(whyFailed("edited"), /evidence or a mockup/);
  assert.equal(target(), before);
  writeFileSync(shot("edited"), "shot\n");

  commitIn(repo, "mockup.png", "another mock\n");
  before = target();
  assert.equal(await merge("edited"), "blocked");
  assert.match(whyFailed("edited"), /evidence or a mockup/);
  assert.equal(target(), before);
  commitIn(repo, "mockup.png", "mock\n");

  commitIn(worktree, "more", "unseen\n");
  before = target();
  assert.equal(await merge("edited"), "blocked");
  assert.match(whyFailed("edited"), /not the one approved/);
  assert.equal(target(), before);
  git(worktree, "reset", "-q", "--hard", "HEAD~1");

  commitIn(repo, "elsewhere", "moved\n");
  assert.equal(await merge("edited"), "merged");
});

test("a hold set after the approval defers the merge", options, async () => {
  await reviewed("held");
  using((db) => {
    addInput(db, "t/held", `ship ${codes("held")[0]}`);
    holdOrder(db, "t/held", "owner");
  });
  const target = git(repo, "rev-parse", "main");
  assert.equal(churn(["wake", "t/held"]).status, 0);
  await until(() => !waking("t/held"), "the held wake to end");
  assert.equal(git(repo, "rev-parse", "main"), target);
  assert.equal(mergeRow("t/held"), undefined);

  assert.equal(churn(["release", "t/held"]).status, 0);
  await until(() => orderState("t/held") === "merged", "the merge after the release");
  await settled("held");
});

test("a lane without an owner gate lands as before", options, async () => {
  await reviewed("plainly", "plain", "merge");
  assert.equal(orderState("t/plainly"), "merged");
  assert.deepEqual(codes("plainly"), []);
});

test("a feature draft in the gated lane becomes separate orders", options, async () => {
  const slice = (id: string, after: string[]) => ({
    id, title: `Slice ${id}`, kind: "feat", change: "c", outcome: "o", proof: "p", after, touches: [], adds: [],
  });
  const feature = {
    title: "Two screens", need: "n", evidence: [], decisions: [], assumptions: [], decided: [],
    slices: [slice("s1", []), slice("s2", ["s1"])],
  } as unknown as FeatureDraft;
  const id = using((db) => {
    const id = createRequest(db, { repo, text: "two screens" });
    finishRequest(db, id, { kind: "feature", feature });
    return id;
  });
  const at = pathsOfRequest(id);
  const db = openDb(at.db);
  try {
    const orders = await handInDraft(at, db, id, { lane: "ui", wake: () => {} });
    assert.equal(orders.length, 2);
    for (const table of ["features", "feature_slices", "one_order_features"]) {
      assert.deepEqual(db.prepare(`SELECT 1 FROM ${table}`).all(), [], table);
    }
  } finally {
    db.close();
  }
});

const root = mkdtempSync(join(tmpdir(), "churn-owner-gate-"));
after(() => rmSync(root, { recursive: true, force: true }));

const answers = [
  { answer: "approve", to: "land", affirmative: true },
  { answer: "revise", to: "build", affirmative: false },
];

let databases = 0;
const database = () => openDb(join(root, `${++databases}.sqlite`));

/** An order whose work and review passed, and ways to run more. */
function setup(db: Db = database(), slug = "a") {
  const { orderId } = createOrder(db, {
    factory: "t", repo: "/repo", slug, title: "a title", goal: "a goal", direct: true, definitionHash: "h",
  });
  let attempts = 0;
  const run = (role: string, { state = "passed", outcome = "done", change = null as string | null } = {}) => {
    const n = addTask(db, orderId, { role, brief: "a brief", checks: [] });
    db.prepare("UPDATE tasks SET state = ? WHERE order_id = ? AND n = ?").run(state, orderId, n);
    const id = `${orderId}/${role}/${++attempts}`;
    db.prepare(
      `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, reviewed_change,
         minutes, started_at) VALUES (?, ?, ?, 1, '/run', 'reported', ?, ?, 1, ?)`,
    ).run(id, orderId, `${orderId}#${n}`, outcome, change, new Date().toISOString());
    return id;
  };
  const review = () => run("reviewer", { outcome: "approve", change: "change" });
  /** Opens the gate on a review, and returns its code. */
  const open = (attemptId: string) => {
    const code = gateCode({ order: orderId, attempt: attemptId, change: "change", digest: "digest" });
    const eventId = db.prepare("SELECT event_id FROM events WHERE order_id = ?").get(orderId)!.event_id as string;
    openOwnerGate(db, {
      attemptId, orderId, change: "change", digest: "digest", code, answers, reason: "Look at it.", eventId,
    });
    return code;
  };
  const refusals = () => (["owner", "foreman"] as const).map((by) => mergeRefusal(db, orderId, by, true));
  return { db, orderId, run, review, open, refusals };
}

const records = (db: Db) =>
  ["orders", "events", "owner_gates"].map((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })));

test("both merge actors wait for the affirmative answer", () => {
  const { db, orderId, run, review, open, refusals } = setup();
  run("implementer");
  const code = open(review());
  assert.equal(orderById(db, orderId).state, "blocked");
  assert.deepEqual(db.prepare("SELECT 1 FROM events WHERE settled_at IS NULL").all(), []);
  assert.match(mergeRefusal(db, orderId, "owner", true)!, /owner gate/);
  assert.ok(mergeRefusal(db, orderId, "foreman", true));
  assert.match(addMerge(db, orderId, "owner", () => assert.fail("started"), { review: true })!, /owner gate/);

  addInput(db, orderId, `approve ${code}\n`);
  assert.equal(orderById(db, orderId).state, "open");
  assert.deepEqual(refusals(), [undefined, undefined]);
  const payload = db.prepare("SELECT payload FROM events ORDER BY rowid DESC LIMIT 1").get()!.payload as string;
  assert.equal(JSON.parse(payload).answer, "approve");
});

test("anything but a valid reply is refused and writes nothing", () => {
  const { db, orderId, review, open } = setup();
  const stale = open(review());
  addInput(db, orderId, `revise ${stale}\nMove the button.`);
  const code = open(review());

  const before = records(db);
  for (const text of [
    "Looks good to me.", `yes ${code}`, "approve 000000000000", `approve  ${code}`, ` approve ${code}`,
    `revise ${code}`, `revise ${code}\n \n`, `approve ${stale}`, "Try again.",
  ]) {
    assert.throws(() => addInput(db, orderId, text), new RegExp(`approve ${code}`), text);
  }
  assert.deepEqual(records(db), before);

  const say = () => once(db, "say", "k", () => addInput(db, orderId, `approve ${code}`));
  const first = say();
  assert.deepEqual(say(), { result: first.result, repeated: true });
  const answered = records(db);
  for (const old of [code, stale]) {
    assert.throws(() => addInput(db, orderId, `approve ${old}`), /no longer current/);
  }
  assert.deepEqual(records(db), answered);
});

test("a revision's answer is no request for another reading, and does not permit a merge", () => {
  const { db, orderId, run, review, open, refusals } = setup();
  run("implementer");
  const code = open(review());
  const eventId = addInput(db, orderId, `revise ${code}\nMove the button.`);
  assert.match(refusals()[0]!, /owner gate/);
  const added = addReviewedTask(db, orderId, { role: "reviewer", brief: "b", checks: [] },
    { reviewRole: "reviewer", eventId });
  assert.match((added as { refused: string }).refused, /already read/);
});

test("no other way of going on permits a merge", () => {
  const { db, orderId, run, review, open, refusals } = setup();
  run("implementer", { state: "failed", outcome: "failed" });
  run("implementer");
  const code = open(review());

  assert.throws(() => reopenDelegated(db, orderId, "Try again.", "grant"), /owner gate/);
  assert.throws(() => addInput(db, orderId, "Try again."), new RegExp(code));
  holdOrder(db, orderId, "owner");
  releaseOrder(db, orderId);
  assert.ok(refusals().every(Boolean));
  retireTask(db, orderId, 1, { by: "owner", reason: "superseded", reviewRoles: ["reviewer"] });
  assert.match(refusals()[0]!, /owner gate/);
  assert.match(refusals()[1]!, /owner gate/);
  assert.equal(pendingOwnerGate(db, orderId)!.code, code);
});

test("a later attempt or review voids the approval", () => {
  const attempted = setup();
  attempted.run("implementer");
  addInput(attempted.db, attempted.orderId, `approve ${attempted.open(attempted.review())}`);
  attempted.run("implementer");
  assert.match(mergeRefusal(attempted.db, attempted.orderId, "owner")!, /after the owner gate opened/);

  const reviewed = setup();
  addInput(reviewed.db, reviewed.orderId, `approve ${reviewed.open(reviewed.review())}`);
  reviewed.review();
  assert.match(mergeRefusal(reviewed.db, reviewed.orderId, "owner", true)!, /no approval of the latest review/);
});

test("one order's code does nothing for another, and an order without a gate is as before", () => {
  const db = database();
  const one = setup(db, "one");
  const two = setup(db, "two");
  const plain = setup(db, "plain");
  const code = one.open(one.review());
  two.open(two.review());
  plain.review();

  assert.throws(() => addInput(db, two.orderId, `approve ${code}`), /owner gate/);
  addInput(db, one.orderId, `approve ${code}`);
  assert.equal(mergeRefusal(db, one.orderId, "owner", true), undefined);
  assert.match(mergeRefusal(db, two.orderId, "owner", true)!, /owner gate/);

  assert.deepEqual(plain.refusals(), [undefined, undefined]);
  assert.match(mergeRefusal(db, plain.orderId, "owner", true, { gate: true })!, /owner gate/);
  addInput(db, plain.orderId, `approve ${code}`);
  assert.deepEqual(plain.refusals(), [undefined, undefined]);
});

test("the digest covers the manifest, each screenshot and each mockup, all inside their roots", () => {
  const dir = join(root, "evidence");
  const worktree = join(root, "worktree");
  mkdirSync(dir);
  mkdirSync(worktree);
  const none = readEvidence(dir, worktree);
  assert.deepEqual(none.items, []);

  const manifest = (item: object, extra = {}) =>
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ items: [item], ...extra }));
  const item = { name: "Home", file: "home.png", reference: "mockup.png", width: 100 };
  writeFileSync(join(dir, "home.png"), "shot");
  writeFileSync(join(worktree, "mockup.png"), "mock");
  manifest(item);
  const first = readEvidence(dir, worktree);
  assert.deepEqual(first.items, [{ name: "Home", file: join(dir, "home.png"), reference: join(worktree, "mockup.png") }]);

  const digests = [none.digest, first.digest];
  manifest(item, { at: "now" });
  digests.push(readEvidence(dir, worktree).digest);
  writeFileSync(join(dir, "home.png"), "other shot");
  digests.push(readEvidence(dir, worktree).digest);
  writeFileSync(join(worktree, "mockup.png"), "other mock");
  digests.push(readEvidence(dir, worktree).digest);
  assert.equal(new Set(digests).size, digests.length);

  writeFileSync(join(root, "outside.png"), "x");
  symlinkSync(join(root, "outside.png"), join(dir, "link.png"));
  for (const file of ["../outside.png", join(root, "outside.png"), "link.png"]) {
    manifest({ ...item, file });
    assert.throws(() => readEvidence(dir, worktree), /leaves/, file);
  }
  manifest({ ...item, reference: "../outside.png" });
  assert.throws(() => readEvidence(dir, worktree), /leaves/);
  manifest({ ...item, file: "gone.png" });
  assert.throws(() => readEvidence(dir, worktree), /is missing/);
  writeFileSync(join(dir, "empty.png"), "");
  manifest({ ...item, file: "empty.png" });
  assert.throws(() => readEvidence(dir, worktree), /is empty/);
});

test("the gate is read from the review stage, and its reason tells the exact reply", () => {
  const definition = {
    roles: { reviewer: { kind: "review" }, implementer: { kind: "implement" } },
    stages: {
      build: { name: "build", role: "implementer", action: "work", to: [{ to: "judge", outcomes: ["done"] }] },
      judge: {
        name: "judge", role: "reviewer", action: "work",
        gate: { name: "look", openOn: ["approve"], prompt: "Look.", answers: ["ship", "redo"] },
        to: [
          { to: "build", outcomes: ["changes_requested", "redo"] },
          { to: "land", outcomes: ["ship"] },
        ],
      },
      land: { name: "land", role: "implementer", action: "merge", to: [{ to: "end", outcomes: ["done"] }] },
    },
  } as unknown as FactoryDefinition;
  assert.equal(reviewRole(definition), "reviewer");
  const gate = ownerGate(definition)!;
  assert.deepEqual(gate, {
    stage: "judge",
    prompt: "Look.",
    answers: [{ answer: "ship", to: "land", affirmative: true }, { answer: "redo", to: "build", affirmative: false }],
  });

  const code = gateCode({ order: "t/a", attempt: "a/1", change: "c", digest: "d" });
  assert.match(code, /^[0-9a-f]{12}$/);
  assert.notEqual(code, gateCode({ order: "t/b", attempt: "a/1", change: "c", digest: "d" }));
  assert.deepEqual(parseAnswer(`redo ${code}\r\nSmaller.\n`, { ...gate, code }),
    { answer: "redo", directions: "Smaller.", affirmative: false });

  const reason = gateReason({ ...gate, order: "t/a", code, items: [{ name: "Home", file: "/e/h.png", reference: "/w/m.png" }] });
  for (const part of ["Look.", "/e/h.png", "/w/m.png", `ship ${code}`, `redo ${code}`, "churn say t/a --text-file <file>"]) {
    assert.ok(reason.includes(part), part);
  }
  assert.match(gateReason({ ...gate, order: "t/a", code, items: [] }), /No evidence was recorded/);
});
