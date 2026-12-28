// The guards of `curate answer` and `hand-in`, their replays, and the links from a request to its orders.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { openDb, requestRevision, requestRows } from "../../src/db.ts";
import {
  answer, answered, asking, blocked, clean, draft, handedIn, handIn, listed, newestOrder, noSecondRun, orderCount, prompts,
  proposing, rows, runEnded, settled, sliced, submit, wakes,
} from "../curate-env.ts";
import { cli, PROJECT_STATE_DIR, repo, root, churn } from "../env.ts";
import { drained } from "../wait-state.ts";

/** The revision of a request as the commands' database holds it now. */
function revisionOf(id: string): string {
  const state = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return requestRevision(requestRows(state).find((request) => request.requestId === id)!)!;
  } finally {
    state.close();
  }
}

/** All that a refused command must leave as it was. */
const written = (id: string) => ({
  requests: rows("SELECT * FROM requests ORDER BY rowid"),
  entries: rows("SELECT * FROM request_entries ORDER BY rowid"),
  keys: rows("SELECT * FROM command_keys ORDER BY rowid"),
  links: rows("SELECT * FROM request_orders ORDER BY rowid"),
  orders: orderCount(),
  runs: prompts(id).length,
});

function refused(id: string, message: string, ...args: string[]) {
  const before = written(id);
  const results = [
    answer(id, "43", asking, ...args, "--key", "guarded-refusal"),
    churn(["curate", "hand-in", id, ...args, "--key", "guarded-refusal"]),
  ];
  for (const result of results) {
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stderr.trim(), message);
    assert.equal(result.stdout, "");
  }
  assert.deepEqual(written(id), before);
}

const changed = (id: string) => `request ${id} has changed since it was read`;
const failing = { calls: [], message: { stopReason: "error", errorMessage: "overloaded" } };

test("a stale question, a replaced draft and a changed failure are refused, and nothing is written", async () => {
  for (const [first, next] of [
    [asking, asking],
    [proposing(draft), proposing({ ...draft, title: "Change the answer again" })],
    [failing, failing],
  ] as const) {
    const id = submit(first);
    await settled(id);
    const stale = revisionOf(id);
    await answered(id, "Go on.", next);
    await runEnded(id);
    assert.notEqual(revisionOf(id), stale);
    refused(id, changed(id), "--if-current", stale);
  }
});

test("another repository is refused, and nothing is written", async () => {
  const other = join(root, "other-repo");
  assert.equal(spawnSync("git", ["init", "-q", other]).status, 0);
  const id = submit(proposing(draft));
  await settled(id);
  const real = realpathSync(other);
  refused(id, `request ${id} is not of ${real}`, "--repo", real, "--if-current", revisionOf(id));
});

test("--if-current is refused by every other command", () => {
  for (const args of [["curate", "list", "--json"], ["curate", "new", "--text-file", "x"], ["roster", "--json"]]) {
    const result = churn([...args, "--if-current", "r"]);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /^usage:/);
    assert.equal(result.stdout, "");
  }
});

test("a guarded answer that matches applies once, and stores the text exactly", async () => {
  const id = submit(asking);
  await settled(id);
  const text = 'Say "43" and \'42\'.\n  $(echo no) `no`\n';
  const guard = ["--repo", repo, "--if-current", revisionOf(id), "--key", "guarded-answer"];
  const first = answer(id, text, asking, ...guard);
  assert.equal(first.status, 0, first.stderr);
  await settled(id);
  const again = answer(id, text, asking, ...guard);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, first.stdout);
  await noSecondRun(id);
  const answers = listed(id).entries.filter((entry: any) => entry.kind === "answer");
  assert.deepEqual(answers.map((entry: any) => entry.text), [text]);
  assert.equal(prompts(id).length, 2);
});

const links = (id: string) =>
  rows("SELECT order_id FROM request_orders WHERE request_id = ? ORDER BY rowid", id).map((row) => row.order_id);

test("a repeated keyed hand-in prints the first result and wakes once, and links its order", async () => {
  const id = submit(proposing(draft));
  await settled(id);
  const before = orderCount();
  const args = ["curate", "hand-in", id, "--repo", repo, "--if-current", revisionOf(id), "--key", "hand-once"];
  const run = () => promisify(execFile)(process.execPath, [cli, ...args], { cwd: repo });
  const results = await Promise.all(Array.from({ length: 4 }, run));

  assert.equal(new Set(results.map((result) => result.stdout)).size, 1);
  const [made] = JSON.parse(results[0]!.stdout).orders;
  await blocked(made.slug);
  const again = churn(args);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, results[0]!.stdout);
  assert.equal(await wakes(made), 1);
  assert.equal(orderCount(), before + 1);
  assert.deepEqual(links(id), [made.order]);
});

test("a hand-in that is killed after its commit is replayed", async () => {
  const id = submit(proposing(draft));
  await settled(id);
  const before = orderCount();
  const args = ["curate", "hand-in", id, "--key", "hand-killed"];
  const child = spawn(process.execPath, [cli, ...args], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] });
  const exit = once(child, "exit");
  // The result is printed after the commit.
  const [printed] = await once(child.stdout!, "data");
  child.kill("SIGKILL");
  await exit;

  const again = churn(args);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, String(printed));
  assert.equal(orderCount(), before + 1);
  const [made] = JSON.parse(again.stdout).orders;
  assert.deepEqual(links(id), [made.order]);
  // The kill may have come before the wake.
  assert.equal(churn(["wake", made.order]).status, 0);
  // The order may be blocked already, and this wake not yet at its lock.
  await drained(`main.ts wake-run ${made.order}$`);
  await blocked(made.slug);
});

test("an automatic hand-in and each slice of a feature are linked to their request", async () => {
  const own = submit(proposing(clean));
  await handedIn(own);
  const { order_id, slug } = newestOrder();
  assert.deepEqual(links(own), [order_id]);
  await blocked(slug);

  const id = submit({ calls: [["propose_feature", sliced]] }, "--external");
  await settled(id);
  const orders = handIn(id);
  assert.deepEqual(links(id), orders.map((order) => order.order));
  for (const order of orders) await blocked(order.slug);
});
