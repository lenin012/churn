import {
  blocked, briefOf, commitOnMain, deliver, ledgerLines, mainHead, mergeFailures, merged, model, options, orderOf, rolesOf,
  rows, testProofs, withDb,
} from "../feature-landing-env.ts";
import { git, repo, root, churn, until } from "../env.ts";
import { drained, merging, pending, waking } from "../wait-state.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  createOrder, createRequest, defaultLanding, migrations, openDb, orderById, setDefaultLanding, setOneOrderFeature,
} from "../../src/db.ts";
import type { Call } from "../fake.ts";

/** A one-order feature as hand-in makes it, or a standalone order, which the foreman's script then runs. */
function seed(slug: string, script: (prompt: string) => Call[], oneOrder = true) {
  model.scripts[slug] = script;
  withDb((db) => {
    const requestId = oneOrder ? createRequest(db, { repo, text: "Add a feature." }) : undefined;
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: `Build both parts of ${slug}.`, direct: false, definitionHash: "",
    });
    if (requestId) setOneOrderFeature(db, orderId, requestId, { reviewer: "reviewer", verifier: "tester-fixer" });
  });
  const woken = churn(["wake", `t/${slug}`]);
  assert.equal(woken.status, 0, woken.stderr);
}

const done = (report: string) => `say ${report}\\nOUTCOME: done`;

/** The foreman as its role says, after it first tries to give the findings to an implementer. */
function foreman(files: string[], verdict: string, { tokens = 1000, repair = "" } = {}) {
  let tasks = 0;
  const add = (role: string, script: string): Call => {
    tasks++;
    return ["add_task", { role, brief: `Do it.\n\nstub:\n${script}` }];
  };
  const start = (task: number): Call => ["start_attempt", { task }];
  return (prompt: string): Call[] => {
    if (prompt.includes("a new work order")) return [add("planner", done("The plan has its steps.")), start(1)];
    if (prompt.includes("(planner) ended.")) {
      return [...files.map((file) => add("implementer", `write ${file} yes\nusage ${tokens}\n${done("Did it.")}`)), start(2)];
    }
    const step = Number(/\/implementer\/(\d+) of task/.exec(prompt)?.[1]);
    if (step < files.length) return [start(step + 2)];
    if (step) return [add("reviewer", `say Finding: ${files[0]} is wrong.\\nOUTCOME: ${verdict}`), start(tasks)];
    if (prompt.includes("(reviewer) ended.")) {
      return [
        ["add_task", { role: "implementer", brief: "Fix it." }],
        add("tester-fixer", `${repair}\n${done("Fixed.")}`),
        start(tasks),
      ];
    }
    return prompt.includes("(tester-fixer) ended.") ? [["merge", {}]] : [];
  };
}

const record = (attemptId: string) => {
  const [row] = rows(`SELECT run_dir FROM attempts WHERE attempt_id = '${attemptId}'`);
  return JSON.parse(readFileSync(join(row!.run_dir!, "attempt.json"), "utf8"));
};
const results = (slug: string) => rows(`SELECT result FROM decisions JOIN events USING (event_id)
  WHERE order_id = 't/${slug}'`).map((row) => row.result);

test("one cold review of the whole change goes to the warm tester-fixer, and the full gate lands it", options, async () => {
  seed("both", foreman(["a1", "a2"], "changes_requested", { repair: "write a1 fixed" }));
  await merged("both");
  assert.deepEqual(rolesOf("both"), ["planner", "implementer", "implementer", "reviewer", "tester-fixer"]);

  const review = briefOf("both/reviewer/1");
  assert.match(review, /Build both parts of both\./);
  assert.match(review, /\+\+\+ b\/a1[\s\S]+\+\+\+ b\/a2/);
  assert.match(review, /OUTCOME: too_large/);
  assert.equal(record("both/reviewer/1").resumes, undefined);
  assert.equal(record("both/implementer/2").resumes, "both/implementer/1");

  const verifier = record("both/tester-fixer/1");
  assert.equal(verifier.resumes, "both/implementer/2");
  assert.equal(verifier.transcriptPath, record("both/implementer/1").transcriptPath);
  assert.equal(verifier.testLine, true);
  const brief = briefOf("both/tester-fixer/1");
  assert.match(brief, /## The review of the whole change[\s\S]+Finding: a1 is wrong\./);
  assert.doesNotMatch(brief, /The review asked for changes/);
  assert.ok(results("both").some((result) => result!.includes("its findings go there")));

  const landed = orderOf("both").merged_commit!;
  assert.deepEqual(testProofs("both"), [{ commit_sha: landed, passed: 1 }]);
  // The tester-fixer proved the typecheck on that commit before the gate did.
  const gate = ledgerLines().filter((line) => line.commit === landed && line.edge === "end").slice(-3);
  assert.deepEqual(gate.map((line) => line.check), ["install", "typecheck", "test"]);
});

test("findings that do not fit one task block the order for the owner", options, async () => {
  seed("large", foreman(["b1"], "too_large"));
  await blocked("large");
  assert.match(orderOf("large").reason!, /do not fit one task[\s\S]+Finding: b1 is wrong\./);
  assert.deepEqual(rolesOf("large"), ["planner", "implementer", "reviewer"]);
  assert.notEqual(churn(["merge", "t/large"]).status, 0);
});

test("a session near its window is not resumed, and an approval goes to the tester-fixer too", options, async () => {
  seed("full", foreman(["c1"], "approve", { tokens: 180_000 }));
  await merged("full");
  assert.deepEqual(rolesOf("full"), ["planner", "implementer", "reviewer", "tester-fixer"]);
  assert.equal(record("full/tester-fixer/1").resumes, undefined);
  assert.match(briefOf("full/tester-fixer/1"), /The reviewer approved the change\./);
});

test("a protected path is asked of the owner once, at the final landing", options, async () => {
  seed("guarded", foreman(["guard-d", "d2"], "approve"));
  await blocked("guarded");
  assert.match(orderOf("guarded").reason!, /changes protected paths guard-d; only the owner merges it/);
  assert.deepEqual(rolesOf("guarded"), ["planner", "implementer", "implementer", "reviewer", "tester-fixer"]);
  assert.deepEqual(testProofs("guarded"), []);
  const asked = churn(["merge", "t/guarded"]);
  assert.equal(asked.status, 0, asked.stderr);
  await until(() => orderOf("guarded").state === "merged", "guarded to merge");
  await merged("guarded");
  assert.equal(testProofs("guarded").length, 1);
});

test("a one-order feature sent back gets one more tester-fixer task and no second review", options, async () => {
  const slug = "sent-back";
  const route = foreman(["guard-e"], "approve");
  seed(slug, (prompt) =>
    prompt.includes("Event: the owner sent the change back")
      ? [
          ["add_task", { role: "reviewer", brief: "Review it again." }],
          ["add_task", { role: "tester-fixer", brief: `Revise it.\n\nstub:\nwrite e-revised yes\n${done("Revised.")}` }],
          ["start_attempt", { task: 5 }],
        ]
      : route(prompt),
  );
  await blocked(slug);
  const main = mainHead();

  const words = "Also write `e-revised`.\n  Keep $HOME as it is.";
  const file = join(root, `${slug}.say`);
  writeFileSync(file, `${words}\n`);
  const sent = churn(["say", `t/${slug}`, "--text-file", file]);
  assert.equal(sent.status, 0, sent.stderr);

  await blocked(slug);
  assert.match(orderOf(slug).reason!, /changes protected paths guard-e; only the owner merges it/);
  assert.deepEqual(rolesOf(slug), ["planner", "implementer", "reviewer", "tester-fixer", "tester-fixer"]);
  assert.equal(rows(`SELECT 1 FROM tasks WHERE order_id = 't/${slug}' AND role = 'reviewer'`).length, 1);
  assert.ok(results(slug).some((result) => result!.includes("a feature gets one review")));
  const brief = briefOf(`${slug}/tester-fixer/2`);
  assert.ok(brief.includes(`## The owner's directions\n\n${words}`), brief);
  assert.match(brief, /## The review of the whole change[\s\S]+They win over the goal, the plan and the review/);
  assert.equal(mainHead(), main);

  const asked = churn(["merge", `t/${slug}`]);
  assert.equal(asked.status, 0, asked.stderr);
  await until(() => orderOf(slug).state === "merged", `${slug} to merge`);
  await merged(slug);
  assert.equal(git(repo, "show", "main:e-revised"), "yes");
});

/** Runs an order to its approval, and leaves the merge to the test. */
async function approved(slug: string, kind: "standalone" | "one-order feature") {
  const oneOrder = kind === "one-order feature";
  const script = oneOrder ? foreman([`${slug}-a`], "approve") : deliver(slug, ["approve"]);
  const merges = ["The review approved the change.", "(tester-fixer) ended.", "Event: the merge failed"];
  seed(slug, (prompt) => (merges.some((event) => prompt.includes(event)) ? [] : script(prompt)), oneOrder);
  const last = oneOrder ? "tester-fixer" : "reviewer";
  await until(
    () =>
      rolesOf(slug).at(-1) === last &&
      !rows(`SELECT 1 FROM tasks WHERE order_id = 't/${slug}' AND state != 'passed'`).length &&
      !pending(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to be approved`,
  );
  assert.equal(orderOf(slug).state, "open", orderOf(slug).reason);
}

/**
 * `churn merge`, killed as git reaches `phase` of the update of main. An exit in `prepared` aborts the update. With
 * `wt`, only the `wt step push` child dies, and the merge lives to see it fail.
 */
async function killedMerge(slug: string, phase: "prepared" | "committed", victim: "merge" | "wt" = "merge") {
  const hook = join(repo, ".git/hooks/reference-transaction");
  // The brackets keep awk from matching its own arguments.
  const command = victim === "wt" ? `churn-${slug} [s]tep push` : `main.ts merge-run t\\/${slug}$`;
  writeFileSync(
    hook,
    `#!/bin/sh\n[ "$1" = ${phase} ] && grep -q ' refs/heads/main$' || exit 0\nrm "$0"\n` +
      `ps -ax -o pid=,command= | awk '/${command}/ { print $1 }' | xargs kill -9\n` +
      (phase === "prepared" ? "exit 1\n" : ""),
  );
  chmodSync(hook, 0o700);
  try {
    const result = churn(["merge", `t/${slug}`]);
    assert.equal(result.status, 0, result.stderr);
    await until(() => !existsSync(hook) && !merging(`t/${slug}`), "the merge to be killed");
    await drained(`${repo}.churn-${slug} step push`);
  } finally {
    rmSync(hook, { force: true });
    // wt may have left the main checkout half updated.
    git(repo, "reset", "-q", "--hard");
  }
}

async function reconciled(slug: string) {
  const result = churn(["reconcile"]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => orderOf(slug).state !== "open" && !rows("SELECT * FROM merges").length, `${slug} to settle`);
}

const branchHead = (slug: string) => git(repo, "rev-parse", `churn/${slug}`);
const starts = () => ledgerLines().filter((line) => line.edge === "start");

for (const [kind, name] of [["standalone", "alone"], ["one-order feature", "whole"]] as const) {
  for (const advanced of [false, true]) {
    const target = advanced ? "advanced" : "unmoved";
    test(`a ${kind} merge killed after main moves is finished by reconcile, target ${target}`, options, async () => {
      const slug = `${name}-${target}`;
      await approved(slug, kind);
      await killedMerge(slug, "committed");
      const tip = branchHead(slug);
      assert.equal(mainHead(), tip);
      assert.equal(orderOf(slug).state, "open");
      // Only the record can give this to the order.
      const home = kind === "standalone" && !advanced ? "recorded-home" : null;
      if (home) withDb((db) => db.prepare("UPDATE default_landings SET home_commit = ?").run(home));

      if (advanced) commitOnMain(`past-${slug}`);
      const main = mainHead();
      const checked = starts().length;
      await reconciled(slug);

      assert.equal(orderOf(slug).state, "merged", orderOf(slug).reason);
      assert.equal(orderOf(slug).merged_commit, tip);
      assert.equal(rows(`SELECT landed_home_commit FROM orders WHERE order_id = 't/${slug}'`)[0]!.landed_home_commit, home);
      assert.equal(mainHead(), main);
      assert.equal(git(repo, "log", "--format=%H", "main").split("\n").filter((commit) => commit === tip).length, 1);
      assert.deepEqual(
        rows(`SELECT name FROM outbox WHERE name IN ('order.merged', 'order.blocked')
          AND json_extract(data, '$.id') = 't/${slug}'`),
        [{ name: "order.merged" }],
      );
      assert.deepEqual(mergeFailures(slug), []);
      assert.equal(starts().length, checked);
      // The clean-up follows the record of the merge, and the merge row outlives neither.
      assert.equal(existsSync(`${repo}.churn-${slug}`), false);
      assert.equal(git(repo, "branch", "--list", `churn/${slug}`), "");
    });
  }
}

test("a fast-forward that fails after main moved keeps its record for the next merge", options, async () => {
  const slug = "push-died";
  await approved(slug, "standalone");
  await killedMerge(slug, "committed", "wt");
  await blocked(slug);
  const tip = branchHead(slug);
  assert.equal(mainHead(), tip);
  const checked = starts().length;

  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await until(() => orderOf(slug).state === "merged" && !rows("SELECT * FROM merges").length, `${slug} to merge`);

  assert.equal(orderOf(slug).merged_commit, tip);
  assert.equal(mainHead(), tip);
  assert.deepEqual(mergeFailures(slug), []);
  assert.equal(starts().length, checked);
});

for (const [slug, gone] of [["aborted", false], ["renamed", true]] as const) {
  const since = gone ? ", also when the recorded target is gone" : "";
  test(`a merge killed before main moves takes the guarded path again${since}`, options, async () => {
    await approved(slug, "standalone");
    const main = mainHead();
    await killedMerge(slug, "prepared");
    const tip = branchHead(slug);
    assert.equal(mainHead(), main);
    assert.equal(orderOf(slug).state, "open");
    // As after the owner renamed the target that the merge had recorded.
    if (gone) withDb((db) => db.prepare("UPDATE default_landings SET target = 'gone' WHERE order_id = ?").run(`t/${slug}`));

    commitOnMain(`past-${slug}`);
    await reconciled(slug);

    assert.equal(orderOf(slug).state, "merged", orderOf(slug).reason);
    const landed = orderOf(slug).merged_commit!;
    assert.notEqual(landed, tip);
    assert.equal(mainHead(), landed);
    const checked = starts().filter((line) => line.commit === landed).map((line) => line.check);
    assert.deepEqual(checked, ["install", "typecheck", "test"]);
  });
}

test("a database from before the landing records keeps its orders and gains the table", () => {
  const path = join(mkdtempSync(join(tmpdir(), "churn-")), "factory.db");
  const before = migrations.findIndex((migration) => migration.includes("CREATE TABLE default_landings"));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE schema_version (version INTEGER NOT NULL)");
  for (const migration of migrations.slice(0, before)) old.exec(migration);
  old.prepare("INSERT INTO schema_version VALUES (?)").run(before);
  old.prepare(
    `INSERT INTO orders (order_id, factory, repo, slug, title, goal, branch, state, definition_hash, created_at, updated_at)
     VALUES ('t/old', 't', '/r', 'old', 'old', 'g', 'churn/old', 'open', '', 'at', 'at')`,
  ).run();
  old.close();

  const db = openDb(path);
  try {
    assert.equal(orderById(db, "t/old").state, "open");
    assert.equal(defaultLanding(db, "t/old"), undefined);
    const landing = { attemptId: "t/old/reviewer/1", target: "main", commit: "c", homeCommit: "h" };
    setDefaultLanding(db, "t/old", landing);
    assert.deepEqual(defaultLanding(db, "t/old"), landing);
  } finally {
    db.close();
  }
});

test("a branch that main already holds, with no landing of its merge, is refused on review", options, async () => {
  const slug = "by-hand";
  await approved(slug, "standalone");
  git(repo, "merge", "-q", "--ff-only", `churn/${slug}`);

  const result = churn(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await blocked(slug);
  assert.equal(orderOf(slug).merged_commit, null);
  assert.deepEqual(mergeFailures(slug), [{ cause: "review" }]);
});
