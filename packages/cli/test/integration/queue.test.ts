// Queued starts: the stand-in foreman against a fake model, with stub workers in real hc terminals.
// The cases that run the lead use the real pi for it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createOrder, lock, openDb } from "../../src/db.ts";
import {
  finished, HOME, makeRepo, processes, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, started, until,
} from "../env.ts";
import { type Call, fakeModel, withoutPi } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { drained, pending, waking } from "../wait-state.ts";

const files = foremanFactory();
// The check waits while this file exists, which holds the only worker.
const hold = join(root, "hold");
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!
  .replace("attempts: 2\n", "attempts: 2\n    workers: 1\n")
  .replace('fixed: { run: "', `fixed: { run: "while test -e ${hold}; do sleep 0.1; done; `);
makeRepo(files);
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: 120_000 };

const brief = "Do it.\n\nstub:\nwrite fixed yes\nsay Did it.\\nCOMMIT: test: add fixed file\\nOUTCOME: done";
const firstStart = (note?: string): Call[] => [
  ["add_task", { role: "implementer", brief }],
  ["start_attempt", { task: 1, note }],
];
const startsOne = (prompt: string) => (prompt.includes("a new work order") ? firstStart() : []);

function rows(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const order = (slug: string) => rows("SELECT state, reason FROM orders WHERE slug = ?", slug)[0];
const tasks = (slug: string) => rows("SELECT state FROM tasks WHERE order_id = ?", `t/${slug}`).map((t) => t.state);
const attempts = (slug: string) => rows("SELECT * FROM attempts WHERE order_id = ? ORDER BY rowid", `t/${slug}`);
const unsettled = (slug: string) => rows("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", `t/${slug}`).length;
const queued = (slug: string) => rows("SELECT 1 FROM queued_starts WHERE order_id = ?", `t/${slug}`).length;
const rosterOrder = (slug: string) =>
  JSON.parse(churn(["roster", "--json"]).stdout).repos[0].orders.find((o: { slug: string }) => o.slug === slug);
const rosterQueued = (slug: string) => rosterOrder(slug).queued;

function file(name: string, text: string) {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
}

function handIn(slug: string) {
  const result = churn(["order", "--title", slug, "--goal-file", file(`${slug}.goal`, `The goal of ${slug}.\n`), "--direct"]);
  assert.equal(result.status, 0, result.stderr);
}

/** Until the foreman is done with the order's events, whatever its workers and its queued start do. */
const answered = (slug: string) => until(() => !pending(`t/${slug}`) && !waking(`t/${slug}`), `the foreman on ${slug}`);

// The order of the reads matters: an attempt's end changes its task and adds its event in one step.
const settled = (slug: string) =>
  until(
    () => queued(slug) === 0 && !tasks(slug).includes("running") && !pending(`t/${slug}`) && !waking(`t/${slug}`),
    `${slug} to settle`,
  );

/** An order whose worker keeps the only place until `hold` is removed. */
async function holdWorker(slug: string) {
  writeFileSync(hold, "");
  model.scripts[slug] = startsOne;
  handIn(slug);
  await answered(slug);
  assert.deepEqual(tasks(slug), ["running"]);
}

async function queue(slug: string) {
  handIn(slug);
  await answered(slug);
  assert.equal(queued(slug), 1);
}

test("a start that finds every worker busy happens when the attempt ends", options, async () => {
  await holdWorker("held");
  model.scripts.second = (prompt) => (prompt.includes("a new work order") ? firstStart("Mind the note.") : []);
  await queue("second");
  assert.deepEqual(order("second"), { state: "open", reason: null });
  assert.deepEqual(attempts("second"), []);
  assert.equal(rosterQueued("second"), true);

  rmSync(hold);
  await settled("second");
  await settled("held");

  assert.deepEqual(tasks("second"), ["passed"]);
  const [attempt, ...more] = attempts("second");
  assert.deepEqual([attempt.attempt_id, more], ["second/implementer/1", []]);
  assert.match(readFileSync(join(attempt.run_dir, "brief.md"), "utf8"), /## Note\n\nMind the note\./);
  assert.equal(model.prompts.second!.length, 2);
  assert.match(model.prompts.second![1]!, /attempts left: 1/);
  assert.equal(rosterQueued("second"), false);
});

test("the start queued first happens first", options, async () => {
  await holdWorker("ahead");
  // Against the order of the slugs.
  model.scripts.zulu = startsOne;
  model.scripts.alpha = startsOne;
  await queue("zulu");
  await queue("alpha");

  rmSync(hold);
  await settled("zulu");
  await settled("alpha");
  await settled("ahead");

  assert.deepEqual(
    rows("SELECT attempt_id FROM attempts WHERE order_id IN ('t/zulu', 't/alpha') ORDER BY rowid").map((a) => a.attempt_id),
    ["zulu/implementer/1", "alpha/implementer/1"],
  );
});

test("a wake that finds a worker free starts the queued task once", options, async () => {
  await holdWorker("busy");
  model.scripts.raised = (prompt) => {
    if (prompt.includes("a new work order")) return firstStart();
    return prompt.includes("the owner says") ? [["start_attempt", { task: 1 }]] : [];
  };
  await queue("raised");

  const path = join(repo, ".factory/factory.yaml");
  const before = readFileSync(path, "utf8");
  writeFileSync(path, before.replace("workers: 1", "workers: 2"));
  try {
    const said = churn(["say", "t/raised", "--text-file", file("go", "Go on.")]);
    assert.equal(said.status, 0, said.stderr);
    await answered("raised");

    assert.deepEqual(tasks("raised"), ["running"]);
    assert.equal(queued("raised"), 0);
    assert.equal(attempts("raised").length, 1);
    assert.deepEqual(order("raised"), { state: "open", reason: null });
  } finally {
    writeFileSync(path, before);
    rmSync(hold);
  }
  await settled("raised");
  await settled("busy");
  assert.deepEqual(tasks("raised"), ["passed"]);
});

test("an attempt settled as lost starts what is queued", options, async () => {
  model.scripts.orphan = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief: "Do it.\n\nstub:\nsleep 60" }], ["start_attempt", { task: 1 }]]
      : [];
  handIn("orphan");
  await answered("orphan");
  const { run_dir: runDir } = attempts("orphan")[0];
  // The wrapper records the group once it has spawned the agent.
  await until(() => attempts("orphan")[0].group_pid, "the agent");
  model.scripts.heir = startsOne;
  await queue("heir");

  const [wrapper] = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n");
  const agents = processes(runDir).filter((pid) => pid !== wrapper);
  process.kill(Number(wrapper), "SIGKILL");
  try {
    await finished(attempts("orphan")[0].terminal);
    assert.equal(churn(["reconcile"]).status, 0);
    assert.equal(attempts("orphan")[0].result, "lost");
    await settled("heir");
    await settled("orphan");
  } finally {
    // The agent has a group of its own, so it outlives a wrapper that is killed this way.
    for (const pid of agents) spawnSync("kill", ["-9", pid]);
  }
  assert.deepEqual(tasks("heir"), ["passed"]);
  assert.match(model.prompts.orphan!.at(-1)!, /attempt orphan\/implementer\/1 of task 1 \(implementer\) ended\. Result: lost\./);
});

test("a worker that exits before work gives its place to the queued start", options, async () => {
  const release = join(root, "early.release");
  model.scripts.early = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief: `Do it.\n\nstub:\nwait ${release}\nexit 3` }], ["start_attempt", { task: 1 }]]
      : [];
  model.scripts.next = startsOne;
  try {
    handIn("early");
    await answered("early");
    assert.deepEqual(tasks("early"), ["running"]);
    await queue("next");
    assert.deepEqual(attempts("next"), []);
  } finally {
    writeFileSync(release, "");
  }
  await settled("next");
  await settled("early");

  assert.deepEqual(tasks("next"), ["passed"]);
  const [first, ...more] = attempts("early");
  assert.deepEqual([first.result, more], ["not_started", []]);
  assert.deepEqual(order("early"), { state: "blocked", reason: first.summary });
  assert.deepEqual(tasks("early"), ["waiting"]);
  assert.equal(queued("early"), 0);
  assert.equal(model.prompts.early!.length, 1);
});

for (const [slug, how] of [["asked", "its wrapper"], ["reasked", "reconcile"]] as const) {
  test(`the lead is asked again when ${how} blocks an order that did not start`, { ...options, skip: withoutPi }, async () => {
    const release = join(root, `${slug}.release`);
    const script = how === "reconcile" ? "status blocked:kind=auth\nsleep 60" : `wait ${release}\nexit 3`;
    const lead = join(repo, ".factory/workers/lead");
    const log = join(PROJECT_STATE_DIR, "lead/lead.log");
    const { terminal, runDir } = started("implementer", slug, script);
    // Another order that has not started, so that the lead has something to order.
    const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
    createOrder(db, { factory: "t", repo, slug: `idle-${slug}`, title: slug, goal: "g", direct: true, definitionHash: "h" });
    db.close();
    rmSync(log, { force: true });
    mkdirSync(lead);
    writeFileSync(
      join(lead, "worker.md"),
      "---\ndescription: The lead.\nharness:\n  type: pi\n  model: fake/fake\n---\nYou are the lead.\n",
    );
    try {
      if (how === "reconcile") {
        await until(() => rows("SELECT summary FROM attempts WHERE order_id = ?", `t/${slug}`)[0].summary, "the prompt");
        const [wrapper] = spawnSync("pgrep", ["-f", `main.ts attempt ${runDir}`], { encoding: "utf8" }).stdout.split("\n");
        const agents = processes(runDir).filter((pid) => pid !== wrapper);
        process.kill(Number(wrapper), "SIGKILL");
        for (const pid of agents) spawnSync("kill", ["-9", pid]);
        await finished(terminal);
        assert.equal(churn(["reconcile"]).status, 0);
      } else {
        writeFileSync(release, "");
        await finished(terminal);
      }
      await until(() => existsSync(log), "a run of the lead");
      await drained(`main.ts lead-run --again ${repo}$`);
      assert.equal(order(slug).state, "blocked");
    } finally {
      rmSync(lead, { recursive: true });
    }
  });
}

test("a queued start that fails does not keep the place from the next one", options, async () => {
  await holdWorker("holder");
  for (const slug of ["roleless", "in-the-way", "last"]) {
    model.scripts[slug] = startsOne;
    await queue(slug);
  }
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: 5_000 });
  db.exec("UPDATE tasks SET role = 'ghost' WHERE order_id = 't/roleless'");
  db.close();
  // The branch name is taken by a file in the way, so wt cannot make the worktree.
  writeFileSync(`${repo}.churn-in-the-way`, "in the way");

  rmSync(hold);
  for (const slug of ["holder", "roleless", "in-the-way", "last"]) await settled(slug);

  assert.deepEqual(order("roleless"), { state: "blocked", reason: 'the factory has no role "ghost" any more' });
  assert.equal(order("in-the-way").state, "blocked");
  assert.equal(order("in-the-way").reason, attempts("in-the-way")[0].summary);
  for (const slug of ["roleless", "in-the-way"]) {
    const next =
      "Repair the factory, the worktree or the launcher. To resume, say what you did in a file, then " +
      `run \`churn say t/${slug} --text-file <file>\``;
    const { reason, ownerAction, mergeable } = rosterOrder(slug);
    assert.deepEqual([ownerAction, mergeable], [{ kind: "fix" }, false]);
    assert.ok(reason.startsWith((order(slug).reason as string).trimEnd()) && reason.endsWith(next), reason);
    assert.doesNotMatch(reason, /churn merge/);
  }
  assert.deepEqual([queued("roleless"), queued("in-the-way")], [0, 0]);
  assert.deepEqual(tasks("last"), ["passed"]);
});

// Last, because a later `churn reconcile` or `churn roster` would wake the orders that this leaves unhandled.
test("churn reconcile wakes an open order with an unhandled event, unless it is locked, waits, or was made by hand", options, async () => {
  model.scripts.missed = startsOne;
  handIn("missed");
  await settled("missed");
  // As if the wrapper had died before its wake.
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  let release: (() => void) | undefined;
  try {
    db.exec("UPDATE events SET settled_at = NULL WHERE event_id = 'ended:missed/implementer/1'");
    const create = (slug: string, dependsOn?: string[]) =>
      createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", dependsOn });
    const guarded = create("guarded");
    release = lock(join(PROJECT_STATE_DIR, "orders/guarded/wake.lock"));
    create("after-guarded", [guarded.orderId]);
    const { terminal } = started("implementer", "by-hand", "write fixed yes\nsay Did it.\\nCOMMIT: test: add fixed file\\nOUTCOME: done");
    await finished(terminal);

    const result = churn(["reconcile"]);
    assert.equal(result.status, 0, result.stderr);
    await settled("missed");
    assert.equal(model.prompts.missed!.length, 3);
    assert.match(model.prompts.missed![2]!, /attempt missed\/implementer\/1 of task 1 \(implementer\) ended\./);
    for (const slug of ["guarded", "after-guarded", "by-hand"]) {
      assert.equal(unsettled(slug), 1, slug);
      assert.equal(model.prompts[slug], undefined, slug);
      assert.equal(existsSync(join(PROJECT_STATE_DIR, "orders", slug, "wake.log")), false, slug);
    }
  } finally {
    release?.();
    db.close();
  }
});
