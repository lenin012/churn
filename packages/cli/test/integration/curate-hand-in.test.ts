// Handing a curator's draft in, and what `churn say` does with the order that comes of it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { FeatureDraft, OrderDraft } from "../../src/draft.ts";
import {
  answer, answered, asking, blocked, blockedOrder, clean, draft, ended, handedIn, handIn, listed, marked, newestOrder,
  orderCount, prompts, proposing, rows, say, slice, sliced, submit, wakes, woken,
} from "../curate-env.ts";
import { churn, cli, finished, git, repo, root, started, worker } from "../env.ts";

const { need } = draft;
const facts = (orderId: string) => {
  const { kind, need, files } = rows("SELECT kind, need, files FROM orders WHERE order_id = ?", orderId)[0];
  return { kind, need, files: JSON.parse(files) };
};

test("a feature with no guesses waits, and is then handed in once", async () => {
  const part = (id: string, title: string, after: string[]) =>
    ({ ...slice(id), title, change: `Change of ${id}.`, touches: id === "s1" ? ["src/a.ts"] : [], after });
  const feature: FeatureDraft = {
    ...sliced,
    decided: [{ field: "outcome", text: "Keep it small." }],
    slices: [part("s1", "First part", []), part("s2", "Second part", ["s1", "s1"]), part("s3", "Third part", [])],
  };
  const id = submit(asking);
  await ended(id);
  const before = orderCount();
  const request = await answered(id, "1. outcome.o1: 43", { calls: [["propose_feature", feature]] });
  assert.equal(request.state, "drafted");
  assert.equal(orderCount(), before);
  const runs = prompts(id).length;

  const orders = handIn(id);

  assert.equal(listed(id).state, "handed_in");
  assert.equal(orders.length, 3);
  assert.equal(orderCount(), before + 3);
  orders.forEach(({ order, slug }, index) => {
    const { goal } = rows("SELECT goal FROM orders WHERE order_id = ?", order)[0];
    for (const text of [`Change of s${index + 1}.`, need, "Keep it small.", "1. Which?", "1. outcome.o1: 43"]) {
      assert.ok(goal.includes(text), `the goal of ${slug} lacks ${text}`);
    }
    for (const other of [1, 2, 3].filter((n) => n !== index + 1)) assert.ok(!goal.includes(`Change of s${other}.`));
    const [input] = rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'input' ORDER BY rowid LIMIT 1", order);
    assert.equal(JSON.parse(input.payload).direct, false);
    assert.deepEqual(facts(order), { kind: "feat", need, files: [...(index ? [] : ["src/a.ts"]), `s${index + 1}.ts`] });
  });
  const [first, second, third] = orders;
  assert.deepEqual(
    rows("SELECT order_id, depends_on FROM order_dependencies WHERE order_id IN (?, ?, ?)", ...orders.map((o) => o.order)),
    [{ order_id: second!.order, depends_on: first!.order }],
  );
  assert.deepEqual([first!, second!, third!].map((order) => woken(order.slug)), [true, false, true]);
  assert.equal(prompts(id).length, runs);
  for (const order of [first!, third!]) await blocked(order.slug);
});

test("a draft with no guesses is handed in by the run, once", async () => {
  const before = orderCount();
  const id = submit(proposing(clean));
  await handedIn(id);

  assert.equal(orderCount(), before + 1);
  const { order_id, slug, goal } = newestOrder();
  for (const text of [clean.title, clean.need, clean.evidence[0]!.quote]) assert.ok(goal.includes(text), text);
  const [input] = rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'input' ORDER BY rowid LIMIT 1", order_id);
  assert.equal(JSON.parse(input.payload).direct, false);
  assert.deepEqual(rows("SELECT 1 FROM order_dependencies WHERE order_id = ?", order_id), []);
  await blocked(slug);
  assert.ok(woken(slug));

  assert.deepEqual(handIn(id), []);
  assert.equal(orderCount(), before + 1);
  const late = answer(id, "44", asking);
  assert.equal(late.status, 1);
  assert.equal(late.stderr.trim(), `request ${id} is handed_in`);
});

test("an answer that leaves no guess gets the draft handed in by its run", async () => {
  const id = submit(proposing(draft));
  await ended(id);
  const before = orderCount();
  const result = answer(id, "Yes, a new file holds it.", proposing(clean));
  assert.equal(result.status, 0, result.stderr);
  await handedIn(id);

  assert.equal(orderCount(), before + 1);
  const { slug, goal } = newestOrder();
  assert.ok(goal.includes("Yes, a new file holds it."), goal);
  await blocked(slug);
});

test("a single draft with an assumption waits, and a hand-in makes one order of it", async () => {
  const id = submit(proposing(draft));
  const before = orderCount();
  assert.equal((await ended(id)).state, "drafted");
  assert.equal(orderCount(), before);

  const orders = handIn(id);

  assert.equal(orders.length, 1);
  assert.equal(orderCount(), before + 1);
  const { goal } = rows("SELECT goal FROM orders WHERE order_id = ?", orders[0]!.order)[0];
  for (const text of [draft.evidence[0]!.quote, "A new file holds it."]) assert.ok(goal.includes(text), text);
  assert.deepEqual(facts(orders[0]!.order), { kind: "fix", need: draft.need, files: ["src/a.ts", "new.ts"] });
  await blocked(orders[0]!.slug);
});

test("a second hand-in creates nothing", async () => {
  const id = submit(proposing(draft));
  await ended(id);
  const [made] = handIn(id);
  const count = orderCount();
  assert.deepEqual(handIn(id), []);
  assert.equal(orderCount(), count);
  await blocked(made!.slug);
});

test("a request with no draft, or an unknown one, is not handed in", async () => {
  const id = submit(asking);
  await ended(id);
  const count = orderCount();
  for (const [request, message] of [[id, `request ${id} is asked`], ["nope", "no request nope"]] as const) {
    const result = churn(["curate", "hand-in", request]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), message);
  }
  assert.equal(orderCount(), count);
  assert.equal(listed(id).state, "asked");
});

const inputs = (orderId: string, text: string) =>
  rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'input'", orderId)
    .filter((event) => JSON.parse(event.payload).text === text).length;
const reopened = (orderId: string) =>
  rows("SELECT 1 FROM outbox WHERE name = 'order.reopened' AND json_extract(data, '$.id') = ?", orderId).length;

const setOrderState = (orderId: string, state: string) => rows("UPDATE orders SET state = ? WHERE order_id = ?", state, orderId);

test("a repeated say with the same key prints the first line and does nothing", async () => {
  const made = await blockedOrder();
  const first = say(made.order, "once", "--key", "repeat");
  assert.equal(first.status, 0, first.stderr);
  await blocked(made.slug);
  const woke = await wakes(made);

  for (const [orderId, text] of [[made.order, "once"], ["t/nope", "other"]] as const) {
    const again = say(orderId, text, "--key", "repeat");
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, first.stdout);
  }

  assert.equal(inputs(made.order, "once"), 1);
  assert.equal(inputs(made.order, "other"), 0);
  assert.equal(rows("SELECT state FROM orders WHERE order_id = ?", made.order)[0].state, "blocked");
  assert.equal(reopened(made.order), 1);
  assert.equal(await wakes(made), woke);
  await blocked(made.slug);
});

test("a marked say records its carrier once, and an unmarked one records none", async () => {
  const made = await blockedOrder();
  const payloadOf = (text: string) =>
    rows("SELECT payload FROM events WHERE order_id = ? AND kind = 'input'", made.order)
      .map((event) => JSON.parse(event.payload)).find((payload) => payload.text === text);
  const count = () => rows("SELECT 1 FROM events WHERE order_id = ?", made.order).length;

  const plain = say(made.order, "plain");
  assert.equal(plain.status, 0, plain.stderr);
  await blocked(made.slug);
  assert.ok(!("carriedBy" in payloadOf("plain")));

  const first = marked(() => say(made.order, "carried", "--key", "carried"));
  assert.equal(first.status, 0, first.stderr);
  await blocked(made.slug);
  const { text, say: said, carriedBy } = payloadOf("carried");
  assert.deepEqual({ text, say: said, carriedBy }, { text: "carried", say: true, carriedBy: "driver" });
  assert.equal(reopened(made.order), 2);
  const woke = await wakes(made);
  const before = { events: count(), payload: payloadOf("carried") };

  const again = say(made.order, "carried", "--key", "carried");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, first.stdout);
  assert.deepEqual({ events: count(), payload: payloadOf("carried") }, before);
  assert.equal(reopened(made.order), 2);
  assert.equal(await wakes(made), woke);
  await blocked(made.slug);
});

test("a repeated say still prints the first line after the order has ended", async () => {
  const made = await blockedOrder();
  const first = say(made.order, "before the end", "--key", "ended");
  assert.equal(first.status, 0, first.stderr);
  await blocked(made.slug);
  const woke = await wakes(made);

  for (const state of ["merged", "cancelled"]) {
    setOrderState(made.order, state);
    const again = say(made.order, "before the end", "--key", "ended");
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout, first.stdout);
    const unkeyed = say(made.order, "before the end");
    assert.equal(unkeyed.status, 1);
    assert.equal(unkeyed.stderr.trim(), `work order ${made.order} is ${state}`);
  }

  assert.equal(inputs(made.order, "before the end"), 1);
  assert.equal(await wakes(made), woke);
  setOrderState(made.order, "blocked");
  await blocked(made.slug);
});

test("a refused say stores no key", async () => {
  const made = await blockedOrder();
  setOrderState(made.order, "cancelled");
  const refused = say(made.order, "later", "--key", "refused");
  assert.equal(refused.status, 1);
  assert.deepEqual(rows("SELECT 1 FROM command_keys WHERE key = 'refused'"), []);

  setOrderState(made.order, "blocked");
  const result = say(made.order, "later", "--key", "refused");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(inputs(made.order, "later"), 1);
  await blocked(made.slug);
});

test("two says with no key add two events, and an empty key is refused", async () => {
  const made = await blockedOrder();
  for (let n = 0; n < 2; n++) {
    const result = say(made.order, "twice");
    assert.equal(result.status, 0, result.stderr);
    await blocked(made.slug);
  }
  assert.equal(inputs(made.order, "twice"), 2);

  const empty = say(made.order, "empty", "--key", "");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /^usage:/);
  assert.equal(inputs(made.order, "empty"), 0);
  await blocked(made.slug);
});

// The ADR numbers that Hand in reserves (ADR 0098). The last tests change the shared factory, so they stay last.

const writingAdrs = (title: string, needs_adr: string | string[] | null): OrderDraft =>
  ({ ...draft, title, decisions: { follows: [], needs_adr } });
const drafted = async (script: object) => {
  const id = submit(script);
  assert.equal((await ended(id)).state, "drafted");
  return id;
};
const reservations = () => rows("SELECT 1 FROM adr_numbers").length;
const numbersOf = (orderId: string) =>
  rows("SELECT number FROM adr_numbers WHERE order_id = ? ORDER BY number", orderId).map(({ number }) => number);

/** The brief of a worker that is started on the order, once it has ended. */
async function briefOf(role: string, slug: string) {
  const { terminal, runDir } = started(role, slug, "say OUTCOME: done");
  const brief = readFileSync(join(runDir, "brief.md"), "utf8");
  await finished(terminal);
  await blocked(slug);
  return brief;
}

test("a factory that has not opted in reserves no number", async () => {
  const id = await drafted(proposing(writingAdrs("Keep a store", "A store.")));
  const [made] = handIn(id);
  await blocked(made!.slug);
  assert.equal(reservations(), 0);
  assert.ok(!(await briefOf("planner", made!.slug)).includes("## ADR numbers"));
});

const handingIn = (id: string) =>
  new Promise<{ order: string; slug: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "curate", "hand-in", id], { cwd: repo, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(stdout).orders[0]) : reject(new Error(stderr))));
  });

const numberingFactory = `schemaVersion: "0.2.0"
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
  limits:
    attempts: 2
  adrNumbering:
    directory: notes/decisions
    filenamePattern: '^D(\\d+)_.+\\.txt$'
  checks:
    typecheck: { run: "true" }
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
    finish:
      worker: tester-fixer
      prompt: Verify.
      x-churn: { checks: [typecheck] }
      to: end
`;

test("two hand-ins at once get different numbers, which their briefs name, and none is given again", async () => {
  const files = {
    ".factory/factory.yaml": numberingFactory,
    ".factory/workers/planner/worker.md": worker("spec"),
    ".factory/workers/implementer/worker.md": worker("implement"),
    ".factory/workers/reviewer/worker.md": worker("review"),
    ".factory/workers/tester-fixer/worker.md": worker("verify"),
    "notes/decisions/D0007_a.txt": "seven\n",
    "notes/decisions/index.txt": "unrelated\n",
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  git(repo, "add", ".factory", "notes");
  git(repo, "commit", "-q", "-m", "number the ADRs");
  writeFileSync(join(repo, "notes/decisions/D0050_b.txt"), "not committed\n");

  const decisions = ["The first decision.", "The second decision."];
  const ids = [
    await drafted(proposing(writingAdrs("Decide the first", decisions[0]!))),
    await drafted(proposing(writingAdrs("Decide the second", decisions[1]!))),
  ];
  const made = await Promise.all(ids.map(handingIn));
  assert.deepEqual(made.flatMap(({ order }) => numbersOf(order)).sort(), [8, 9]);

  for (const [index, { order, slug }] of made.entries()) {
    await blocked(slug);
    const [number] = numbersOf(order);
    for (const role of ["planner", "implementer"]) {
      const brief = await briefOf(role, slug);
      const section = brief.slice(brief.indexOf("## ADR numbers"));
      assert.ok(section.startsWith("## ADR numbers"), brief);
      assert.ok(section.includes(`- ${number}: ${decisions[index]}`), section);
      assert.ok(!section.includes(decisions[1 - index]!), section);
    }
  }

  const cancelled = churn(["cancel", made[0]!.order]);
  assert.equal(cancelled.status, 0, cancelled.stderr);
  const id = await drafted(proposing(writingAdrs("Decide two more", ["A third.", "A fourth."])));
  const [third] = handIn(id);
  assert.deepEqual(numbersOf(third!.order), [10, 11]);
  await blocked(third!.slug);

  const count = reservations();
  assert.deepEqual(handIn(id), []);
  assert.equal(reservations(), count);
});

const guessed = [{ field: "title", kind: "internal" as const, text: "The title names it." }];
const feature = (title: string, needs_adr: string[], slices: FeatureDraft["slices"]) => ({
  calls: [["propose_feature", {
    ...sliced, title, assumptions: guessed, decisions: { follows: [], needs_adr }, slices,
  } satisfies FeatureDraft]],
});

test("a one-order feature gets all its numbers, and each slice of a split one its own", async () => {
  const whole = await drafted(feature("Build as one", ["E.", "F."], [
    { ...slice("s1"), needs_adr: "E." }, { ...slice("s2"), needs_adr: "F." },
  ]));
  const [one, ...others] = handIn(whole);
  assert.deepEqual(others, []);
  assert.deepEqual(numbersOf(one!.order), [12, 13]);
  await blocked(one!.slug);

  const split = await drafted(feature("Build in slices", ["G.", "H."], [
    { ...slice("s1"), kind: "spike", needs_adr: "G." }, { ...slice("s2"), needs_adr: ["H."] }, slice("s3"),
  ]));
  const orders = handIn(split);
  assert.deepEqual(orders.map(({ order }) => numbersOf(order)), [[14], [15], [], []]);
  for (const { slug } of orders.slice(0, 3)) await blocked(slug);
});

test("an order that needs no ADR, or that no draft made, gets no number", async () => {
  const count = reservations();
  const id = await drafted(proposing(writingAdrs("Decide nothing", null)));
  const [made] = handIn(id);
  await blocked(made!.slug);
  const goal = join(root, "goal.md");
  writeFileSync(goal, "Do it directly.\n");
  const direct = churn(["order", "--title", "Direct work", "--goal-file", goal, "--direct"]);
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(reservations(), count);
});
