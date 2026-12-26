// A whole feature from hand-in to the default branch: the real pi against a fake model, which only answers the foreman.
import { git, repo, root, sf, until } from "./env.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  alive, createOrder, joinLine, lineTickets, openDb, removeTicket, rosterRows,
} from "../src/db.ts";
import { roster } from "../src/roster.ts";
import {
  attemptsOf, blocked, briefOf, commitOnMain, deliver, enroll, holdLine, inLine, ledger, ledgerLines, mainHead, merged,
  mergeFailures, model, needing, options, orderOf, repairing, rolesOf, rows, slice, testProofs, withDb,
} from "./feature-landing-env.ts";

test("slices land on the feature branch, and the proved whole feature lands on main", options, async () => {
  const landing = "land-a-proved-feature";
  model.scripts["proof-one"] = deliver("proof-one", ["changes_requested", "approve"]);
  model.scripts["proof-two"] = deliver("proof-two", ["approve"]);
  const main = mainHead();
  let moved: string;
  const slices = [slice("s1", "proof-one", []), slice("s2", "proof-two", ["s1"])];
  // Main moves while the landing waits in line, so that the merge has to rebase.
  const release = holdLine();
  try {
    await enroll("A proved feature", slices, "write verified yes");
    await until(() => inLine() === 2, "the landing to wait");
    assert.equal(mainHead(), main);
    moved = commitOnMain("moved");
  } finally {
    release();
  }
  await merged(landing);

  for (const slug of ["proof-one", "proof-two"]) assert.equal(orderOf(slug).state, "merged");
  assert.deepEqual(rolesOf("proof-one"), ["implementer", "reviewer", "implementer", "reviewer"]);
  assert.match(briefOf(attemptsOf("proof-one")[3]!.attempt_id!), /^\+fixed$/m);

  assert.deepEqual(rolesOf(landing), ["tester-fixer"]);
  const brief = briefOf(attemptsOf(landing)[0]!.attempt_id!);
  for (const part of ["A proved feature is missing.", "## Draft decisions", '"0032"', "The first."]) {
    assert.ok(brief.includes(part), part);
  }
  for (const { title, outcome, proof } of slices) {
    for (const part of [`Outcome: ${outcome}`, `Proof (inspect, ${proof.where}): ${proof.shows}`]) {
      assert.ok(brief.includes(part), `${title}: ${part}`);
    }
  }
  assert.deepEqual(brief.match(/^diff --git .*$/gm), [
    "diff --git a/proof-one b/proof-one",
    "diff --git a/proof-two b/proof-two",
  ]);

  const candidate = orderOf(landing).merged_commit!;
  assert.equal(mainHead(), candidate);
  assert.equal(git(repo, "rev-parse", `${candidate}~${git(repo, "rev-list", "--count", `${moved}..${candidate}`)}`), moved);
  const proofs = rows(`SELECT name, commit_sha, passed FROM proofs WHERE order_id = 't/${landing}'
    AND instr(log_path, '/merge/') ORDER BY rowid`);
  assert.deepEqual(proofs, ["install", "typecheck", "test"].map((name) => ({ name, commit_sha: candidate, passed: 1 })));
  const lines = ledgerLines();
  for (const name of ["install", "typecheck", "test"]) {
    const runs = lines.filter(({ check, commit }) => check === name && commit === candidate);
    assert.deepEqual(runs.map(({ edge }) => edge), ["start", "end"], name);
  }
  // Only the landing order ran anything besides the typecheck.
  assert.deepEqual(
    [...new Set(lines.filter(({ check }) => check !== "typecheck").map(({ branch }) => branch))],
    [`sf/${landing}`],
  );
});

test("two ready features and a diagnostic take turns, and the diagnostic proves nothing", options, async () => {
  const landings = ["land-a-diagnosed-feature", "land-a-plain-feature"] as const;
  for (const slug of ["queue-one", "queue-two"]) model.scripts[slug] = deliver(slug, ["approve"]);
  writeFileSync(ledger, "");
  // Holds the line until the diagnostic and a landing wait in it together.
  const release = holdLine();
  try {
    await enroll("A diagnosed feature", [slice("s1", "queue-one", [])], "write diagnosed yes\nsf check test");
    await enroll("A plain feature", [slice("s1", "queue-two", [])], "write plain yes");
    await until(() => inLine() === 3, "the diagnostic and a landing to wait");
    assert.deepEqual(ledgerLines().filter(({ check }) => check !== "typecheck"), []);
  } finally {
    release();
  }
  for (const slug of landings) await merged(slug);

  // The diagnostic ran one test, and each landing ran an install and a test. No two overlapped.
  const turns = ledgerLines().filter(({ check }) => check !== "typecheck");
  assert.equal(turns.length, 10);
  for (let i = 0; i < turns.length; i += 2) {
    assert.deepEqual(turns[i + 1], { ...turns[i]!, edge: "end" });
    assert.equal(turns[i]!.edge, "start");
  }
  const [diagnosed] = landings;
  assert.equal(turns.filter(({ check, branch }) => check === "test" && branch === `sf/${diagnosed}`).length, 4);
  assert.deepEqual(
    rows(`SELECT commit_sha, instr(log_path, '/merge/') > 0 AS merge FROM proofs
      WHERE order_id = 't/${diagnosed}' AND name = 'test'`),
    [{ commit_sha: orderOf(diagnosed).merged_commit, merge: 1 }],
  );
});

test("a failed candidate leaves main, and its repair waits in line again and lands once proved", options, async () => {
  const landing = "land-a-mended-feature";
  model.scripts["mend-one"] = deliver("mend-one", ["approve"]);
  await needing("mended", async (main) => {
    let release: (() => void) | undefined;
    let atFailure: string | undefined;
    model.scripts[landing] = repairing(() => {
      atFailure = mainHead();
      release = holdLine();
    });
    try {
      await enroll("A mended feature", [slice("s1", "mend-one", [])], "", "write mended yes");
      await until(() => release && inLine() === 2, "the repaired candidate to wait");
      assert.deepEqual([atFailure, mainHead(), orderOf(landing).state], [main, main, "open"]);
    } finally {
      release?.();
    }
    await merged(landing);

    const [failure, ...more] = mergeFailures(landing);
    assert.deepEqual([failure.cause, more], ["check", []]);
    const told = briefOf(attemptsOf(landing)[1]!.attempt_id!);
    assert.ok(told.includes(`## The merge failed the check \`test\` on the commit \`${failure.commit}\` rebased onto main`));
    assert.ok(told.includes(`(full log: \`${failure.checks[0].logPath}\`)`));
    assert.match(told, /~~~~\nMISSING-mended\n~~~~/);
    const candidate = orderOf(landing).merged_commit!;
    assert.equal(mainHead(), candidate);
    assert.deepEqual(testProofs(landing), [
      { commit_sha: failure.commit, passed: 0 },
      { commit_sha: candidate, passed: 1 },
    ]);
  });
});

test("the foreman may not land a protected path of a feature, and the owner may", options, async () => {
  const landing = "land-a-guarded-feature";
  model.scripts["ward-one"] = deliver("ward-one", ["approve"]);
  const main = mainHead();
  await enroll("A guarded feature", [slice("s1", "ward-one", [])], "write guard-one yes");
  await blocked(landing);
  assert.equal(orderOf(landing).reason, "merge: changes protected paths guard-one; only the owner merges it");
  assert.equal(mainHead(), main);

  const asked = sf(["merge", `t/${landing}`]);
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
    const reconciled = sf(["reconcile"]);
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
      "write tracked yes\nsf check test",
    );
    await until(() => orderOf("track-one").state === "merged", "the first slice to land");
    assert.deepEqual(snapshot().feature, {
      feature: requestId,
      title: "A tracked feature",
      order: `t/${landing}`,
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
    await until(() => {
      const { task, linePlace } = snapshot().feature;
      return task.state === "passed" && linePlace === 2;
    }, "the landing to wait");
    const waiting = snapshot();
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
