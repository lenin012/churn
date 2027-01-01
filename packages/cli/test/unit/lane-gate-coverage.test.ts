import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { FactoryDefinition, Lane } from "@churn/contracts";
import { directorySource, loadDefinition } from "@churn/definition";
import {
  addInput, addMerge, addReviewedTask, addTask, createOrder, type Db, holdOrder, mergeRefusal, once, openDb,
  nextEvent, openOwnerGate, orderById, orderHistory, pendingOwnerGate, releaseOrder, reopenDelegated, retireTask, rosterRows,
} from "../../src/db.ts";
import { gateCode, gateReason, ownerGate, parseAnswer, readEvidence } from "../../src/owner-gate.ts";
import { reviewRole } from "../../src/review.ts";
import { needsOf, type LineRepo } from "../../src/dashboard-line.ts";
import { eventPrompt } from "../../src/prompt.ts";
import { roster } from "../../src/roster.ts";

const source = fileURLToPath(new URL("../../../..", import.meta.url));

test("this repository declares the architecture lane beside its own blueprint", async () => {
  const loaded = await loadDefinition({ ...directorySource(source), defaultBranch: undefined });
  assert.deepEqual(loaded.problems, []);
  assert.ok(loaded.ok);
  const declared = loaded.definition.lanes!.architecture!;
  assert.equal(declared.start, "assess");
  assert.deepEqual(
    Object.values(declared.stages).map((stage) => [stage.name, stage.role, stage.action, stage.checks, stage.gate]),
    [
      ["assess", "architect", "work", [], undefined],
      ["plan", "planner", "work", [], undefined],
      ["implement", "implementer", "work", ["typecheck", "unit"], undefined],
      ["review", "reviewer", "work", [], undefined],
      ["merge", "foreman", "merge", [], undefined],
    ],
  );
  assert.deepEqual(Object.keys(declared.checks), Object.keys(loaded.definition.checks));
  assert.deepEqual(Object.keys(loaded.definition.stages), ["plan", "implement", "spike", "review", "finish", "merge"]);
  const { kind, permissions } = loaded.definition.roles.architect!;
  assert.deepEqual([kind, permissions.access, permissions.unlisted], ["spec", "read", "deny"]);
});

function assertStudioRoute({ start, stages }: Lane) {
  assert.equal(start, "plan");
  assert.deepEqual(
    Object.values(stages).map(({ name, role, checks, to }) =>
      [name, role, checks, to.map((edge) => [edge.to, edge.outcomes])]),
    [
      ["plan", "planner", [], [["implement", ["done"]]]],
      ["implement", "implementer", ["typecheck", "unit", "design"], [["review", ["done"]]]],
      ["review", "reviewer", [], [["implement", ["changes_requested", "revise"]], ["merge", ["merge"]]]],
      ["merge", "foreman", [], [["end", ["done"]]]],
    ],
  );
  const { name, openOn, answers } = stages.review!.gate!;
  assert.deepEqual([name, openOn, answers], ["owner-look", ["approve"], ["merge", "revise"]]);
}

test("this repository declares its lanes beside its own blueprint", async () => {
  const loaded = await loadDefinition({ ...directorySource(source), defaultBranch: undefined });
  assert.deepEqual(loaded.problems, []);
  assert.ok(loaded.ok);
  const { lanes, stages, checks } = loaded.definition;
  for (const name of ["build", "architecture", "integration", "studio-layout", "rules-testing"]) {
    assert.ok(Object.hasOwn(lanes!, name), `there is no lane ${name}`);
  }
  const lane = lanes!["studio-layout"]!;
  assertStudioRoute(lane);
  assert.deepEqual(Object.keys(lane.checks), [...Object.keys(checks), "design"]);
  assert.deepEqual(Object.keys(stages), ["plan", "implement", "spike", "review", "finish", "merge"]);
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
  const open = (attemptId: string, reason = "Look at it.") => {
    const code = gateCode({ order: orderId, attempt: attemptId, change: "change", digest: "digest" });
    const eventId = db.prepare("SELECT event_id FROM events WHERE order_id = ?").get(orderId)!.event_id as string;
    openOwnerGate(db, {
      attemptId, orderId, change: "change", digest: "digest", code, answers, reason, eventId,
    });
    return code;
  };
  const refusals = () => (["owner", "foreman"] as const).map((by) => mergeRefusal(db, orderId, by, true));
  return { db, orderId, run, review, open, refusals };
}

const records = (db: Db) =>
  ["orders", "events", "owner_gates"].map((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })));

test("an open owner gate shows the exact reply reason in the roster and Needs you", () => {
  const { db, orderId, review, open } = setup();
  const attempt = review();
  const code = gateCode({ order: orderId, attempt, change: "change", digest: "digest" });
  const reason = gateReason({ prompt: "Look.", answers, order: orderId, code,
    items: [{ name: "Home", file: "/evidence/home.png", reference: "/repo/mockup.png" }] });
  open(attempt, reason);
  for (const part of ["/evidence/home.png", "/repo/mockup.png", `approve ${code}`, `revise ${code}`,
    `churn say ${orderId} --text-file <file>`]) assert.ok(reason.includes(part), part);
  const repos = roster(rosterRows(db)).repos as LineRepo[];
  const shown = `${reason}\n\nPut your answer or direction in a file, then run \`churn say ${orderId} --text-file <file>\``;
  assert.equal(repos[0]!.orders[0]!.reason, shown);
  assert.equal(repos[0]!.orders[0]!.ownerAction?.kind, "reply");
  assert.equal(needsOf(repos, []).find((need) => need.id === orderId)!.reason, shown);
  const definition = { start: "review", checks: {}, roles: { reviewer: { kind: "review" } }, stages: {
    review: { name: "review", role: "reviewer", checks: [], gate: { name: "look", prompt: "Look.",
      openOn: ["approve"], answers: ["approve", "revise"] },
      to: [{ to: "land", outcomes: ["approve"] }, { to: "build", outcomes: ["revise"] }] },
    land: { name: "land", role: "reviewer", checks: [], action: "merge", to: [] },
  } } as unknown as FactoryDefinition;
  const prompt = eventPrompt(orderHistory(db, orderId), { eventId: "e", kind: "input", payload: { text: "Start." } },
    { roles: ["reviewer"], attempts: 2, lane: { id: "ui", goal: "Change UI.", definition } });
  assert.ok(prompt.includes("Never ask for that merge yourself"));
});

test("an answered owner gate prompts for the build stage and gives the revision directions", () => {
  const { db, orderId, review, open } = setup();
  const code = open(review());
  addInput(db, orderId, `revise ${code}\nMove the button.`);
  const prompt = eventPrompt(orderHistory(db, orderId), nextEvent(db, orderId)!, { roles: [], attempts: 2 });
  assert.ok(prompt.includes('the owner answered "revise" at the owner gate, which leads to stage "build".'));
  assert.ok(prompt.includes("The owner's directions:\nMove the button."));
});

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

