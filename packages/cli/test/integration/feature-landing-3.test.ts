// A whole feature from hand-in to the default branch: the stand-in foreman against a fake model, which answers only it.
import { repo, root, churn, until } from "../env.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import {
  alive, createOrder, joinLine, lineTickets, openDb, removeTicket, rosterRows,
} from "../../src/db.ts";
import { roster } from "../../src/roster.ts";
import {
  blocked, deliver, enroll, holdLine, inLine, mainHead, merged, model, options, orderOf, rolesOf, rows, slice,
  testProofs, withDb,
} from "../feature-landing-env.ts";

test("the foreman may not land a protected path of a feature, and the owner may", options, async () => {
  const landing = "land-a-guarded-feature";
  model.scripts["ward-one"] = deliver("ward-one", ["approve"]);
  const main = mainHead();
  await enroll("A guarded feature", [slice("s1", "ward-one", [])], "write guard-one yes");
  await blocked(landing);
  assert.equal(orderOf(landing).reason, "merge: changes protected paths guard-one; only the owner merges it");
  assert.equal(mainHead(), main);

  const asked = churn(["merge", `t/${landing}`]);
  assert.equal(asked.status, 0, asked.stderr);
  await until(() => orderOf(landing).state === "merged" && !rows("SELECT * FROM merges").length, "the owner's merge");
  assert.equal(mainHead(), orderOf(landing).merged_commit);
  assert.deepEqual(rolesOf(landing), ["tester-fixer"]);
});

test("a reconcile after a killed merge lands the feature once, with no second handoff", options, async () => {
  const landing = "land-an-interrupted-feature";
  model.scripts["halt-one"] = deliver("halt-one", ["approve"]);
  const merge = () => Number(rows(`SELECT pid FROM merges WHERE order_id = 't/${landing}'`)[0]!.pid);
  const release = holdLine();
  try {
    await enroll("An interrupted feature", [slice("s1", "halt-one", [])], "write halted yes");
    await until(() => inLine() === 2, "the landing to wait");
    const pid = merge();
    process.kill(pid, "SIGKILL");
    await until(() => !alive(pid), "the killed merge to end");
    const reconciled = churn(["reconcile"]);
    assert.equal(reconciled.status, 0, reconciled.stderr);
    assert.notEqual(merge(), pid);
  } finally {
    release();
  }
  await merged(landing);

  assert.equal(mainHead(), orderOf(landing).merged_commit);
  assert.deepEqual(rolesOf(landing), ["tester-fixer"]);
  assert.equal(testProofs(landing).length, 1);
  const landed = rows(`SELECT 1 FROM outbox WHERE name = 'order.merged' AND json_extract(data, '$.id') = 't/${landing}'`);
  assert.equal(landed.length, 1);
});

test("the roster shows a feature's progress and its place in its own project's line", options, async () => {
  const landing = "land-a-tracked-feature";
  const [first, second] = ["t/track-one", "t/track-two"] as const;
  model.scripts["track-one"] = deliver("track-one", ["approve"]);
  const gate = Promise.withResolvers<void>();
  const rest = deliver("track-two", ["approve"]);
  model.scripts["track-two"] = async (prompt) => {
    await gate.promise;
    return rest(prompt);
  };

  // Another project, whose line holds two live tickets throughout.
  const other = openDb(join(root, "other.sqlite"));
  const otherRepo = join(root, "other");
  const releases: (() => void)[] = [];
  try {
    const elsewhere = ["one", "two"].map((slug) => {
      const { orderId } = createOrder(other, {
        factory: "u", repo: otherRepo, slug, title: slug, goal: "Wait.", direct: true, definitionHash: "",
      });
      const ticket = joinLine(other, { orderId, repo: otherRepo, pid: process.pid });
      releases.push(() => removeTicket(other, ticket));
      return orderId;
    });
    const snapshot = () => {
      const repos = withDb((db) => roster([...rosterRows(db), ...rosterRows(other)])).repos as any[];
      const here = repos.find((r) => r.repo === repo);
      const there = repos.find((r) => r.repo === otherRepo);
      assert.equal("features" in there, false);
      assert.deepEqual(elsewhere.map((id) => there.orders.find((o: any) => o.order === id).linePlace), [1, 2]);
      const order = (id: string) => here.orders.find((o: any) => o.order === id);
      return { order, feature: here.features.find((f: any) => f.order === `t/${landing}`) };
    };
    const landedOf = (slug: string) => orderOf(slug).merged_commit!.slice(0, 7);

    const releaseFirst = holdLine();
    releases.push(releaseFirst);
    const requestId = await enroll(
      "A tracked feature",
      [slice("s1", "track-one", []), slice("s2", "track-two", ["s1"])],
      "write tracked yes\nchurn check test",
    );
    await until(() => orderOf("track-one").state === "merged", "the first slice to land");
    assert.deepEqual(snapshot().feature, {
      feature: requestId,
      title: "A tracked feature",
      order: `t/${landing}`,
      state: "open",
      linePlace: null,
      landed: null,
      task: { n: 1, role: "tester-fixer", state: "waiting" },
      slices: [{ order: first, landed: landedOf("track-one") }, { order: second, landed: null }],
    });

    gate.resolve();
    await until(() => inLine() === 2, "the tester-fixer's test to wait");
    const testing = snapshot().feature;
    assert.deepEqual(testing.slices, [
      { order: first, landed: landedOf("track-one") },
      { order: second, landed: landedOf("track-two") },
    ]);
    assert.deepEqual([testing.task.state, testing.linePlace, testing.landed], ["running", 2, null]);

    releases.push(holdLine());
    const candidate = withDb((db) => lineTickets(db, repo)[2]!.orderId);
    releaseFirst();
    await until(
      () =>
        rows(`SELECT state FROM tasks WHERE order_id = 't/${landing}' AND n = 1`)[0]!.state === "passed" &&
        withDb((db) => lineTickets(db, repo)[1]?.orderId) === `t/${landing}`,
      "the landing to wait",
    );
    const waiting = snapshot();
    assert.deepEqual([waiting.feature.task.state, waiting.feature.linePlace], ["passed", 2]);
    assert.equal(waiting.feature.landed, null);
    assert.equal(waiting.order(candidate).linePlace, 1);

    releases.at(-1)!();
    await merged(landing);
    const { feature, order } = snapshot();
    assert.deepEqual([feature.landed, feature.linePlace], [mainHead().slice(0, 7), null]);

    // The feature is beside the order rows, which stay as they were.
    for (const id of [first, second]) {
      assert.deepEqual(order(id).tasks.map((task: any) => task.role), ["implementer", "reviewer"]);
    }
    assert.deepEqual(order(`t/${landing}`).tasks.map((task: any) => task.role), ["tester-fixer"]);
    assert.deepEqual(order(candidate).tasks, []);
  } finally {
    gate.resolve();
    for (const release of releases) release();
    other.close();
  }
});
