// The owner hands in the lane of new work (ADR 0081). The curator tests' repository, with two lanes.
import {
  blocked, clean, ended, handedIn, handIn, listed, newestOrder, orderCount, proposing, rows, settled, sliced, submit,
  wakes,
} from "../curate-env.ts";
import { churn, configure, git, PROJECT_STATE_DIR, repo, root, worker } from "../env.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { handInDraft } from "../../src/curate.ts";
import type { CuratorResult } from "../../src/curator.ts";
import { createRequest, finishRequest, openDb } from "../../src/db.ts";
import type { FeatureDraft } from "../../src/draft.ts";
import { order } from "../../src/order.ts";
import { pathsOfRequest } from "../../src/state.ts";

/** `docs` has one stage; `hotfix` is reviewed and verified, so a feature is one work order there. */
const lanes = `  lanes:
    docs:
      goal: Change the documents.
      blueprint:
        worker: foreman
        start: { to: docs-work }
        stages:
          docs-work: { worker: implementer, prompt: Do it., to: end }
    hotfix:
      goal: Fix an urgent bug.
      blueprint:
        worker: foreman
        start: { to: fix-work }
        stages:
          fix-work: { worker: implementer, prompt: Do it., to: fix-review }
          fix-review:
            worker: reviewer
            prompt: Review.
            to:
              - stage: fix-work
                when: Changes.
                x-churn: { outcomes: [changes_requested] }
              - stage: fix-finish
                when: Approved.
                x-churn: { outcomes: [approve] }
          fix-finish: { worker: tester-fixer, prompt: Verify., to: end }
`;

const factoryFile = join(repo, ".factory/factory.yaml");
const laneFree = readFileSync(factoryFile, "utf8");
const withLanes = laneFree.replace("\nblueprint:\n", () => `\n${lanes}blueprint:\n`);
for (const [name, text] of Object.entries({
  ".factory/factory.yaml": withLanes,
  ".factory/workers/reviewer/worker.md": worker("review"),
  ".factory/workers/tester-fixer/worker.md": worker("verify"),
})) {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), text);
}
git(repo, "add", ".factory");
git(repo, "commit", "-q", "-m", "lanes");

const proposed = { lane: "docs", lane_reason: "It is a document." };
const database = join(PROJECT_STATE_DIR, "churn.sqlite");

/** A drafted request, without a curator run. */
function drafted(result: CuratorResult): string {
  const db = openDb(database);
  const id = createRequest(db, { repo, text: "a lane" });
  finishRequest(db, id, result);
  db.close();
  return id;
}

/** Hands in within this process, waking nothing. */
async function handInTo(id: string, lane?: string) {
  const paths = pathsOfRequest(id);
  const db = openDb(paths.db);
  try {
    return await handInDraft(paths, db, id, { lane, wake: () => {} });
  } finally {
    db.close();
  }
}

const laneOfRequest = (id: string) => rows("SELECT lane FROM requests WHERE request_id = ?", id)[0].lane;
const lanesOf = (orders: { orderId: string }[]) =>
  orders.map(({ orderId }) => rows("SELECT lane FROM orders WHERE order_id = ?", orderId)[0].lane);
const feature = (slices: FeatureDraft["slices"] = sliced.slices): CuratorResult =>
  ({ kind: "feature", feature: { ...sliced, ...proposed, slices } });

test("a clean owner draft waits, and accepting it uses the proposed lane", async () => {
  const before = orderCount();
  const id = submit(proposing({ ...clean, ...proposed }));
  assert.equal((await settled(id)).state, "drafted");
  assert.equal(orderCount(), before);

  const [made] = handIn(id);
  assert.equal(laneOfRequest(id), "docs");
  assert.equal(rows("SELECT lane FROM orders WHERE order_id = ?", made!.order)[0].lane, "docs");
  await blocked(made!.slug);
});

test("the owner's lane decides the route, and is on the request and every order", async () => {
  const one = drafted(feature());
  const made = await handInTo(one, "hotfix");
  assert.equal(made.length, 1);
  assert.deepEqual([laneOfRequest(one), ...lanesOf(made)], ["hotfix", "hotfix"]);

  // With a spike, the slices stay orders of their own, and a landing order follows them.
  const spiked = drafted(feature([{ ...sliced.slices[0]!, kind: "spike" }, sliced.slices[1]!]));
  const orders = await handInTo(spiked, "hotfix");
  assert.deepEqual(lanesOf(orders), ["hotfix", "hotfix", "hotfix"]);

  // `docs` verifies nothing, so there a feature is its slices.
  assert.deepEqual(lanesOf(await handInTo(drafted(feature()))), ["docs", "docs"]);
});

test("an unknown lane, a missing one or a stale revision makes no order", () => {
  const id = drafted({ kind: "order", order: clean });
  const before = orderCount();
  for (const [args, message] of [
    [[], /a lane is required; this factory's lanes are:\n {2}docs: /],
    [["--lane", "nope"], /there is no lane "nope"/],
    [["--lane", "docs", "--if-current", "stale"], /has changed since it was read/],
  ] as const) {
    const result = churn(["curate", "hand-in", id, ...args]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  assert.equal(orderCount(), before);
  assert.equal(listed(id).state, "drafted");
});

test("a repeated key with another lane prints the first result and changes nothing", async () => {
  const id = drafted({ kind: "order", order: { ...clean, ...proposed } });
  const run = (lane: string) => churn(["curate", "hand-in", id, "--key", "lane-repeat", "--lane", lane]);
  const first = run("docs");
  assert.equal(first.status, 0, first.stderr);
  const [made] = JSON.parse(first.stdout).orders;
  await blocked(made.slug);
  const woken = await wakes(made);
  const orders = rows("SELECT order_id, lane FROM orders");

  const again = run("hotfix");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, first.stdout);
  assert.deepEqual(rows("SELECT order_id, lane FROM orders"), orders);
  assert.equal(laneOfRequest(id), "docs");
  assert.deepEqual(await wakes(made), woken);
});

test("order and a new start need a declared lane, and list the choices", () => {
  const file = join(root, "goal.md");
  writeFileSync(file, "A goal.\n");
  const before = orderCount();
  for (const args of [
    ["order", "--title", "Laned", "--goal-file", file],
    ["start", "implementer", "--brief", file, "--order", "laned"],
  ]) {
    for (const [lane, message] of [[[], /a lane is required/], [["--lane", "nope"], /there is no lane "nope"/]] as const) {
      const result = churn([...args, ...lane]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
      assert.match(result.stderr, / {2}docs: Change the documents\.\n {2}hotfix: /);
    }
  }
  assert.equal(orderCount(), before);
});

test("an adaptation of a home with lanes asks for none and has none", async () => {
  const home = join(root, "home");
  git(root, "clone", "-q", repo, home);
  configure(`factories:\n  - path: ${repo}\n    home: { path: ${home}, commit: "${git(home, "rev-parse", "HEAD")}" }\n`);
  try {
    const goalFile = join(root, "adapt.md");
    writeFileSync(goalFile, "Adapt the factory.\n");
    await order({ title: "Adapt it", goalFile, repo, slug: "adapt-it", direct: true, homePatch: true });
    assert.deepEqual(rows("SELECT lane FROM orders WHERE slug = 'adapt-it'"), [{ lane: null }]);
    assert.equal(rows("SELECT 1 FROM home_patches WHERE order_id = 't/adapt-it'").length, 1);
    await blocked("adapt-it");
  } finally {
    configure();
  }
});

test("without lanes a clean owner draft is still handed in by itself", async () => {
  writeFileSync(factoryFile, laneFree);
  const id = submit(proposing(clean));
  await ended(id);
  await handedIn(id);
  assert.equal(laneOfRequest(id), null);
  await blocked(newestOrder().slug);
});
