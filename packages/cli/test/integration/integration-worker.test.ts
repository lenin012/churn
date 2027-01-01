// The integration worker (ADR 0085): the role `integration` in the lane `integration` runs the integration files that
// it names or changes, each time in the test line, and proves only the typecheck. First the curator tests' repository,
// which sets the environment of the whole file.
import { clean, handIn, proposing, rows, settled, submit } from "../curate-env.ts";
import {
  churn, CHURN_STATE_DIR, finished, git, HOME, json, PROJECT_STATE_DIR, repo, root, started, TEST_LIMIT_MS, until, worker,
} from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createOrder, joinLine, lineTickets, openDb, removeTicket } from "../../src/db.ts";
import { type Call, fakeModel } from "../fake.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";
import { mergeRow, orderState, waking } from "../wait-state.ts";

const options = { timeout: TEST_LIMIT_MS };
const ledger = join(root, "ran");
const factoryFile = ".factory/factory.yaml";
const check = (name: string, level: string, more: object = {}) =>
  `    ${name}: ${JSON.stringify({ run: `echo ${name} >> ${ledger}`, level, ...more })}\n`;
const runFiles = (dir: string) => ({ files: `test/${dir}/*.t`, run: `sh -c 'echo "files $*" >> ${ledger}' sh` });
const checks = check("typecheck", "station") + check("unit", "station", { runFiles: runFiles("unit") }) +
  check("rules", "station") + check("integration", "full", { runFiles: runFiles("integration") });

const lane = integrationLane().replace("[typecheck, integration]", "[typecheck, unit, rules, integration]");
const other = `    other:
      goal: Anything else.
      blueprint:
        worker: foreman
        start: { to: build }
        stages:
          build:
            worker: integration
            prompt: Build.
            x-churn: { checks: [typecheck, unit, integration] }
            to: end
`;
const factory = readFileSync(join(repo, factoryFile), "utf8")
  .replace(/  checks:\n    fixed: .*\n/, () => `  layeredChecks: { enabled: true }\n  checks:\n${checks}  lanes:\n${lane}${other}`)
  .replace("checks: [fixed]", "checks: [typecheck, unit, rules, integration]");
for (const [name, text] of Object.entries({
  [factoryFile]: factory,
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  ...integrationWorker,
  "test/unit/old.t": "old\n",
  "test/integration/old.t": "old\n",
  "test/integration/changed.t": "before\n",
})) {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), text);
}
git(repo, "add", ".factory", "test");
git(repo, "commit", "-q", "-m", "the integration lane");

const model = await fakeModel(CHURN_STATE_DIR!, HOME!);

const clearLedger = () => writeFileSync(ledger, "");
const ran = () => readFileSync(ledger, "utf8").split("\n").filter(Boolean);
const database = () => join(PROJECT_STATE_DIR, "churn.sqlite");

function proofs(order: string): string[] {
  const db = new DatabaseSync(database(), { readOnly: true, timeout: 5_000 });
  try {
    return db.prepare("SELECT name FROM proofs WHERE order_id = ? ORDER BY rowid").all(`t/${order}`)
      .map((row) => row.name as string);
  } finally {
    db.close();
  }
}

/** The `churn check` of the worker of an attempt, called directly. */
const asked = (runDir: string, ...names: string[]) =>
  churn(["check", ...names], { CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) });

/** `churn start` for a work order that is made first, in `inLane` or in none with null, and worked by hand. */
function start(role: string, order: string, script: string, inLane: string | null = "integration") {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(database());
  try {
    if (!db.prepare("SELECT 1 FROM orders WHERE order_id = ?").get(`t/${order}`)) {
      const { orderId } = createOrder(db, {
        factory: "t", repo, slug: order, title: order, goal: "g", direct: true, definitionHash: "", lane: inLane ?? undefined,
      });
      // Without its input no attempt's end wakes the foreman.
      db.prepare("DELETE FROM events WHERE order_id = ?").run(orderId);
    }
  } finally {
    db.close();
  }
  return started(role, order, script);
}

async function run(role: string, order: string, script: string, inLane?: string | null) {
  clearLedger();
  const attempt = start(role, order, `${script}\nsay Done.\\nCOMMIT: test: add integration fixture\\nOUTCOME: done`, inLane);
  return { ...attempt, done: await finished(attempt.terminal) };
}

/** Runs `run` while another merge is first in the test line. */
async function held(run: (inLine: () => number, release: () => void) => Promise<void>) {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(database());
  try {
    // A ticket names a work order. A cancelled one is never woken.
    const slug = `ahead-${lineTickets(db, repo).length}-${Date.now()}`;
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug, title: "Ahead", goal: "Hold the line.", direct: true, definitionHash: "",
    });
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(orderId);
    const ticket = joinLine(db, { orderId, repo, pid: process.pid });
    let there = true;
    const release = () => {
      if (there) removeTicket(db, ticket);
      there = false;
    };
    try {
      await run(() => lineTickets(db, repo).length, release);
    } finally {
      release();
    }
  } finally {
    db.close();
  }
}

/** The worker's bare check and a named file, both only after the held line is released. */
async function waitsForTheLine(order: string) {
  let runDir = "";
  await held(async (inLine, release) => {
    clearLedger();
    const attempt = start("integration", order, [
      "write test/integration/a.t a",
      "write test/integration/changed.t after",
      "churn check",
      "churn check integration test/integration/old.t",
      "say Done.\\nCOMMIT: test: update integration fixtures\\nOUTCOME: done",
    ].join("\n"));
    runDir = attempt.runDir;
    await until(() => inLine() === 2, "the integration check to join the test line");
    assert.deepEqual(ran(), ["typecheck"]);

    release();
    const done = await finished(attempt.terminal);
    assert.equal(done.labels["churn.proofs"], "passed");
    assert.deepEqual(ran(), [
      "typecheck", "files test/integration/a.t test/integration/changed.t", "files test/integration/old.t",
    ]);
  });
  return runDir;
}

test("the foreman of a handed in order gives the lane's build tasks to the integration worker", options, async () => {
  const slug = "repair-the-tests";
  const work = (content: string) =>
    `# Work\n\nstub:\nwrite test/integration/${content}.t ${content}\nchurn check\nsay Done.\\nCOMMIT: test: add ${content} integration fixture\\nOUTCOME: done\n`;
  const next = (role: string, brief: string, task: number): Call[] =>
    [["add_task", { role, brief }], ["start_attempt", { task }]];
  model.scripts[slug] = (seen) => {
    if (seen.includes("a new work order")) return next("integration", work("first"), 1);
    if (seen.includes(`Event: attempt ${slug}/integration/1`)) {
      return next("reviewer", "# Work\n\nstub:\nsay OUTCOME: changes_requested\n", 2);
    }
    if (seen.includes(`Event: attempt ${slug}/reviewer/1`)) return next("integration", work("second"), 3);
    return [];
  };

  const title = "Repair the tests";
  const id = submit(proposing({ ...clean, title, lane: "integration", lane_reason: "It repairs tests." }));
  assert.equal((await settled(id)).state, "drafted");
  handIn(id);
  await until(
    () => orderState(`t/${slug}`) !== "open" && !mergeRow(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to end`,
  );

  const attempts = rows("SELECT attempt_id, run_dir FROM attempts WHERE order_id = ? ORDER BY rowid", `t/${slug}`);
  assert.deepEqual(
    attempts.map((a) => a.attempt_id),
    [`${slug}/integration/1`, `${slug}/reviewer/1`, `${slug}/integration/2`],
  );
  for (const { run_dir } of [attempts[0]!, attempts[2]!]) {
    const record = json(run_dir, "attempt.json");
    assert.equal(record.integrating, true);
    assert.equal(record.testLine, true);
    assert.deepEqual(record.checks.map((c: { name: string }) => c.name), ["typecheck", "integration"]);
  }
});

test("its checks wait for the line, run only selected files, and prove only the typecheck", options, async () => {
  const runDir = await waitsForTheLine("selected");
  assert.deepEqual(proofs("selected"), ["typecheck"]);

  clearLedger();
  for (const names of [
    ["integration", "test/unit/old.t"], ["integration", "test/integration/none.t"], ["unit"], ["rules"],
  ]) {
    const refused = asked(runDir, ...names);
    assert.equal(refused.status, 1, `${names.join(" ")}: ${refused.stdout}`);
  }
  assert.deepEqual(ran(), []);
});

test("the role in another lane, an ordinary implementer and a reviewer keep their limits", options, async () => {
  for (const [role, order, inLane, names] of [
    ["integration", "elsewhere", "other", ["typecheck", "unit", "integration"]],
    ["implementer", "ordinary", null, ["typecheck", "unit"]],
  ] as const) {
    await held(async (inLine) => {
      const { done, runDir } = await run(role, order, "write test/integration/b.t b\nchurn check", inLane);
      assert.equal(done.labels["churn.proofs"], "passed", role);
      const record = json(runDir, "attempt.json");
      assert.equal(record.integrating, undefined);
      assert.equal(record.testLine, undefined);
      assert.deepEqual(record.checks.map((c: { name: string }) => c.name), names);
      assert.equal(asked(runDir, "integration").status, 1);
      assert.deepEqual(ran(), ["typecheck"]);
      assert.equal(inLine(), 1);
    });
  }
  const { runDir } = await run("reviewer", "read", "churn check");
  assert.deepEqual(json(runDir, "attempt.json").checks, []);
});

test("with `integration` at level merge it still waits, and the merge runs the whole check", options, async () => {
  const path = join(repo, factoryFile);
  writeFileSync(path, readFileSync(path, "utf8").replace('"level":"full"', '"level":"merge"'));
  git(repo, "commit", "-q", "-m", "integration at merge", factoryFile);

  await waitsForTheLine("merging");
  assert.deepEqual(proofs("merging"), ["typecheck"]);

  const review = start("reviewer", "merging", "stub reviewer:\nsay OUTCOME: approve");
  await finished(review.terminal);
  clearLedger();
  const merged = churn(["merge", "t/merging"]);
  assert.equal(merged.status, 0, merged.stderr);
  await until(() => orderState("t/merging") !== "open" && !mergeRow("t/merging"), "the merge");
  assert.equal(orderState("t/merging"), "merged");
  assert.ok(ran().includes("integration"), ran().join(", "));
});
