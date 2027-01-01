// The whole loop: the stand-in foreman against a fake model, with stub workers in real hc terminals.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { cli, configure, finished, HOME, hc, json, makeRepo, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, terminals, until, WAIT_LIMIT_MS } from "../env.ts";
import { lock, openDb, rosterRows } from "../../src/db.ts";
import { roster } from "../../src/roster.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { exited, waking } from "../wait-state.ts";

makeRepo({
  ...foremanFactory(),
  ".factory/workers/curator/worker.md": `---
description: The curator of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the curator of the test factory.
`,
  ".factory/workers/driver/worker.md": `---
description: The driver of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the driver of the test factory.
`,
});
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const options = { timeout: TEST_LIMIT_MS };

/** A brief whose stub worker does this and reports done. */
const brief = (...lines: string[]) => `Do it.\n\nstub:\n${[...lines, lines.some((line) => line.startsWith("write "))
  ? "say Did it.\\nCOMMIT: test: write worker fixture\\nOUTCOME: done" : "say Did it.\\nOUTCOME: done"].join("\n")}`;
const add = (role: string, text: string): Call => ["add_task", { role, brief: text }];
const startTask = (task: number): Call => ["start_attempt", { task }];

function rows(sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: WAIT_LIMIT_MS });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const order = (slug: string) => rows("SELECT state, reason FROM orders WHERE slug = ?", slug)[0];
const tasks = (slug: string) => rows("SELECT role, state FROM tasks WHERE order_id = ? ORDER BY n", `t/${slug}`).map((t) => `${t.role} ${t.state}`);
const attempts = (slug: string) => rows("SELECT * FROM attempts WHERE order_id = ? ORDER BY rowid", `t/${slug}`);
const unsettled = (slug: string) => rows("SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", `t/${slug}`).length;
const wakes = (slug: string) =>
  spawnSync("pgrep", ["-f", `main.ts wake-run t/${slug}$`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
const wakeLog = (slug: string) => readFileSync(join(PROJECT_STATE_DIR, "orders", slug, "wake.log"), "utf8");

function file(name: string, text: string) {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
}

function handIn(slug: string, { direct = true } = {}) {
  const goal = file(`${slug}.goal`, `The goal of ${slug}.\n`);
  const result = churn(["order", "--title", slug, "--goal-file", goal, ...(direct ? ["--direct"] : [])]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/** Until nothing of the order moves any more. */
// The order of the reads matters: an attempt's end changes its task and adds its event in one step.
const settled = (slug: string) =>
  until(() => {
    const done =
      order(slug).state === "blocked" || (!tasks(slug).some((task) => task.endsWith("running")) && unsettled(slug) === 0);
    return done && !waking(`t/${slug}`);
  }, `${slug} to settle`);

/** Kills the order's wakes, found once. */
async function killWakes(slug: string) {
  const pids = wakes(slug);
  for (const pid of pids) process.kill(pid, "SIGKILL");
  await exited(pids);
}

async function wake(slug: string) {
  const child = spawn(process.execPath, [cli, "wake-run", `t/${slug}`], { cwd: repo, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  const [code] = await once(child, "close");
  assert.equal(code, 0, output);
  return output;
}

const sayNext = (slug: string) => `run \`churn say t/${slug} --text-file <file>\``;
const replyNext = (slug: string) => `Put your answer or direction in a file, then ${sayNext(slug)}`;
const repairNext = (slug: string, what: string) => `Repair ${what}. To resume, say what you did in a file, then ${sayNext(slug)}`;

/** A blocked order's step: the stored diagnostic stays first, and the roster adds the guidance after it. */
function assertStep(slug: string, kind: "reply" | "fix", next: string) {
  const raw = (order(slug).reason as string).trimEnd();
  const { reason, ownerAction, mergeable } = shown(slug);
  assert.deepEqual([ownerAction, mergeable], [{ kind }, false]);
  assert.ok(reason.startsWith(raw) && reason.endsWith(next), reason);
  assert.doesNotMatch(reason, /churn merge/);
}

test("a direct order runs until every task has passed, with no command but churn order", options, async () => {
  model.scripts.straight = (prompt) =>
    prompt.includes("a new work order") ? [add("implementer", brief("write fixed yes")), startTask(1)] : [];
  const made = handIn("straight");
  assert.deepEqual([made.order, made.slug, made.event.slice(0, 6)], ["t/straight", "straight", "input:"]);
  await settled("straight");

  assert.deepEqual(order("straight"), { state: "open", reason: null }, wakeLog("straight"));
  assert.deepEqual(tasks("straight"), ["implementer passed"]);
  const [first, second] = model.prompts.straight!;
  assert.match(first!, /Direct: yes/);
  assert.match(first!, /Roles that may have a task: (planner, implementer|implementer, planner)$/m);
  assert.match(second!, /attempt straight\/implementer\/1 of task 1 \(implementer\) ended\. Result: reported\. Outcome: done\. Checks: fixed passed\./);
  assert.match(second!, /Proofs of the newest commit \w{7}: fixed passed/);
  assert.deepEqual(rows("SELECT tool, model, is_error FROM decisions WHERE event_id = ?", made.event), [
    { tool: "add_task", model: "fake/fake", is_error: 0 },
    { tool: "start_attempt", model: "fake/fake", is_error: 0 },
  ]);
  for (const line of wakeLog("straight").trim().split("\n")) assert.match(line, /^\d{4}-\d\d-\d\dT[\d:.]+Z /);
});

test("a planned order runs the planner, then each implementer task in order", options, async () => {
  model.scripts.planned = (prompt) => {
    if (prompt.includes("a new work order")) return [add("planner", brief()), startTask(1)];
    if (prompt.includes("of task 1 (planner)")) {
      return [add("implementer", brief("write fixed yes")), add("implementer", brief("write more yes")), startTask(2)];
    }
    return prompt.includes("of task 2 (implementer)") ? [startTask(3)] : [];
  };
  handIn("planned", { direct: false });
  await settled("planned");

  assert.deepEqual(tasks("planned"), ["planner passed", "implementer passed", "implementer passed"], wakeLog("planned"));
  assert.deepEqual(attempts("planned").map((a) => a.attempt_id), [
    "planned/planner/1", "planned/implementer/1", "planned/implementer/2",
  ]);
  assert.equal(order("planned").state, "open");
  assert.match(model.prompts.planned![0]!, /Direct: no/);
});

test("a failed check leads to a second attempt that is told why", options, async () => {
  const script = "Do it.\n\nstub implementer/1:\nsay First.\\nOUTCOME: done\nstub implementer/2:\nwrite fixed yes\nsay Second.\\nCOMMIT: fix: repair the failed check\\nOUTCOME: done";
  model.scripts.twice = (prompt) => {
    if (prompt.includes("a new work order")) return [add("implementer", script), startTask(1)];
    return prompt.includes("Task 1 is now failed") ? [["start_attempt", { task: 1, note: "Try the other way." }]] : [];
  };
  handIn("twice");
  await settled("twice");

  assert.deepEqual(tasks("twice"), ["implementer passed"], wakeLog("twice"));
  const [first, second] = attempts("twice");
  const subject = spawnSync("git", ["log", "-1", "--format=%s"], { cwd: `${repo}.churn-twice`, encoding: "utf8" });
  assert.equal(subject.status, 0, subject.stderr);
  assert.equal(subject.stdout.trim(), "fix: repair the failed check");
  assert.doesNotMatch(readFileSync(join(first.run_dir, "brief.md"), "utf8"), /MISSING-FIXED-FILE/);
  const told = readFileSync(join(second.run_dir, "brief.md"), "utf8");
  assert.match(told, /## Note\n\nTry the other way\./);
  assert.match(told, /failed the check `fixed`[\s\S]*MISSING-FIXED-FILE/);
  const [proof] = rows("SELECT log_path FROM proofs WHERE attempt_id = ? AND name = 'fixed' AND NOT passed", "twice/implementer/1");
  assert.ok(told.includes(`Whole log: ${proof.log_path}\n`), told);
  assert.match(told, /may show only the last package/);
  assert.equal(json(second.run_dir, "attempt.json").limits.minutes, 60);
});

test("an order whose attempts run out is blocked", options, async () => {
  model.scripts.spent = (prompt) => {
    if (prompt.includes("a new work order")) return [add("implementer", brief()), startTask(1)];
    // The model tries once more than it may, is refused, and blocks.
    return prompt.includes("attempts left: 0") ? [startTask(1), ["block", { reason: "no attempts left" }]] : [startTask(1)];
  };
  handIn("spent");
  await settled("spent");

  assert.deepEqual(order("spent"), { state: "blocked", reason: "no attempts left" }, wakeLog("spent"));
  assert.equal(shown("spent").reason, `no attempts left. ${replyNext("spent")}`);
  assertStep("spent", "reply", replyNext("spent"));
  assert.equal(attempts("spent").length, 2);
  assert.ok(rows("SELECT result FROM decisions").some((d) => d.result === "refused: task 1 has no attempts left"));
});

test("a model error blocks the order, and churn say asks the same event again", options, async () => {
  let fail = true;
  model.scripts.broken = (prompt) => {
    if (fail) return "fail";
    return prompt.includes("a new work order") ? [add("implementer", brief("write fixed yes")), startTask(1)] : [];
  };
  handIn("broken");
  await settled("broken");
  assert.equal(order("broken").state, "blocked");
  assert.match(order("broken").reason, /^foreman failed: .*fake model error/);
  assert.equal(unsettled("broken"), 1);
  assertStep("broken", "fix", repairNext("broken", "what stopped the foreman, such as the factory or the foreman's sign-in or allowance"));

  fail = false;
  // The late wake of an attempt's wrapper.
  await wake("broken");
  assert.equal(model.prompts.broken!.length, 1);
  assert.equal(unsettled("broken"), 1);
  assert.equal(order("broken").state, "blocked");
  assert.match(order("broken").reason, /^foreman failed: /);
  const said = churn(["say", "t/broken", "--text-file", file("again", "Try again.")]);
  assert.equal(said.status, 0, said.stderr);
  await settled("broken");
  assert.deepEqual(tasks("broken"), ["implementer passed"], wakeLog("broken"));
  assert.deepEqual(order("broken"), { state: "open", reason: null });
  assert.deepEqual([shown("broken").reason, shown("broken").ownerAction], [null, null]);
  assert.match(model.prompts.broken![1]!, /a new work order/);
  assert.match(model.prompts.broken![2]!, /the owner says:\nTry again\./);
});

test("a model that calls no tool leaves the order blocked", options, async () => {
  handIn("idle");
  await settled("idle");
  assert.deepEqual(order("idle"), { state: "blocked", reason: "foreman took no action: That is all." });
  assert.equal(shown("idle").reason, `foreman took no action: That is all. ${replyNext("idle")}`);
  assertStep("idle", "reply", replyNext("idle"));
});

test("a question is answered by a reply, which reopens the order and leaves no step", options, async () => {
  const question = "Should I merge it into the old module?";
  model.scripts.question = (prompt) => {
    if (prompt.includes("a new work order")) return [["block", { reason: question }]];
    if (!prompt.includes("the owner says") || tasks("question").length) return [];
    return [add("implementer", brief("write fixed yes")), startTask(1)];
  };
  handIn("question");
  await settled("question");

  // The words are a question, not an approval, so no merge is offered.
  assert.equal(shown("question").reason, `${question} ${replyNext("question")}`);
  assertStep("question", "reply", replyNext("question"));

  const said = churn(["say", "t/question", "--text-file", file("yes", "Yes, as a new file.")]);
  assert.equal(said.status, 0, said.stderr);
  await settled("question");
  assert.deepEqual(tasks("question"), ["implementer passed"], wakeLog("question"));
  assert.deepEqual(order("question"), { state: "open", reason: null });
  assert.deepEqual([shown("question").reason, shown("question").ownerAction], [null, null]);
});

test("two start_attempt calls in one run start one worker", options, async () => {
  model.scripts.double = (prompt) =>
    prompt.includes("a new work order")
      ? [add("implementer", brief("write fixed yes")), add("implementer", brief()), startTask(1), startTask(2)]
      : [];
  handIn("double");
  await until(() => order("double").state === "blocked" && unsettled("double") === 0 && !waking("t/double"), "double");

  assert.deepEqual(attempts("double").map((a) => a.attempt_id), ["double/implementer/1"]);
  assert.ok(rows("SELECT result FROM decisions").some((d) => d.result === "refused: this event has already started an attempt"));
});

test("two wakes at once ask the model once and start one worker", options, async () => {
  const release = join(root, "race.release");
  model.scripts.race = async (prompt) => {
    // Only one wake may exist by any later prompt, so waiting there would hang.
    if (!prompt.includes("a new work order")) return [];
    await until(() => wakes("race").length === 2, "the second wake");
    return [add("implementer", brief("write fixed yes", `wait ${release}`)), startTask(1)];
  };
  try {
    handIn("race");
    await wake("race");
  } finally {
    writeFileSync(release, "");
  }
  await settled("race");

  assert.deepEqual(tasks("race"), ["implementer passed"], wakeLog("race"));
  assert.equal(attempts("race").length, 1);
  assert.equal(model.prompts.race!.length, 2);
});

test("churn wake starts a background wake and returns at once, unless the order's lock is held", options, async () => {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  model.scripts.background = async (prompt) => {
    if (!prompt.includes("a new work order")) return [];
    await answered;
    return [add("implementer", brief("write fixed yes")), startTask(1)];
  };
  // Not `churn()`: this process serves the model, so a `churn wake` that waited for it would hang a blocking call.
  const churnWake = async () => {
    const child = spawn(process.execPath, [cli, "wake", "t/background"], { cwd: repo, stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    const [code] = await once(child, "close");
    assert.equal(code, 0, output);
    assert.match(output, /^[^\n]+\n$/);
    return JSON.parse(output);
  };
  const line = (started: boolean) => ({ order: "t/background", slug: "background", started });

  // The test holds the lock, as a merge does, while it takes away the wake that the hand-in started.
  const unlock = lock(join(PROJECT_STATE_DIR, "orders/background/wake.lock"));
  try {
    try {
      handIn("background");
      // The hand-in has spawned it, and it waits for the lock.
      assert.equal(wakes("background").length, 1);
      await killWakes("background");
      assert.deepEqual(await churnWake(), line(false));
      assert.deepEqual(wakes("background"), []);
    } finally {
      unlock();
    }

    assert.deepEqual(await churnWake(), line(true));
    await until(() => model.prompts.background?.length === 1, "the background wake to ask");
    const pids = wakes("background");
    assert.equal(pids.length, 1);
    assert.deepEqual(await churnWake(), line(false));
    assert.deepEqual(wakes("background"), pids);
  } finally {
    answer();
  }
  await settled("background");

  assert.deepEqual(tasks("background"), ["implementer passed"], wakeLog("background"));
  assert.deepEqual(order("background"), { state: "open", reason: null });
  assert.equal(attempts("background").length, 1);
  assert.equal(model.prompts.background!.length, 2);

  const none = churn(["wake", "t/none"]);
  assert.deepEqual([none.status, none.stdout], [1, ""]);
  assert.match(none.stderr, /no work order t\/none/);
});

test("a wake killed between the tool's row and the terminal is finished by the next one", options, async () => {
  model.scripts.killed = (prompt) =>
    prompt.includes("a new work order") ? [add("implementer", brief("write fixed yes")), startTask(1)] : [];
  // A terminal that holds the name of the worker's, so that the wake waits after the model has answered.
  const blocker = await hc.run({ name: "killed-implementer", cwd: root, labels: {}, command: { argv: ["sleep", "600"] }, env: {} });
  handIn("killed");
  await until(() => existsSync(join(PROJECT_STATE_DIR, "orders/killed/wake.log")) && wakeLog("killed").includes("the foreman says"), "the answer");
  await killWakes("killed");

  // Reconcile must not take the attempt for lost.
  assert.equal(churn(["reconcile"]).status, 0);
  assert.deepEqual(attempts("killed").map((a) => [a.result, a.terminal]), [["running", null]]);
  assert.equal(unsettled("killed"), 1);

  await hc.kill(blocker.address);
  await wake("killed");
  await settled("killed");
  assert.deepEqual(tasks("killed"), ["implementer passed"], wakeLog("killed"));
  assert.equal(attempts("killed").length, 1);
  assert.equal((await terminals()).filter((t) => t.labels["churn.order"] === "killed").length, 1);
  assert.equal(model.prompts.killed!.length, 2);
});

/** Not `churn roster`, which would first wake an order whose wake was killed. */
function shown(slug: string): any {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return roster(rosterRows(db)).repos.flatMap((r) => r.orders).find((o: any) => o.slug === slug);
  } finally {
    db.close();
  }
}

function held<T>(value: T) {
  let release!: (reply?: T | "fail") => void;
  const reply = new Promise<T | "fail">((resolve) => (release = (other = value) => resolve(other)));
  return { reply, release };
}

const asked = (slug: string, n: number) => until(() => model.prompts[slug]?.length === n, `ask ${n} of ${slug}`);
const foremanRows = (slug: string) => rows("SELECT * FROM foreman_runs WHERE order_id = ?", `t/${slug}`);

test("the roster shows a running foreman, with and without tasks", options, async () => {
  const release = join(root, "shown.release");
  const first = held<Call[]>([add("implementer", brief("write fixed yes", `wait ${release}`)), startTask(1)]);
  const second = held<Call[]>([]);
  model.scripts.shown = (prompt) => (prompt.includes("a new work order") ? first.reply : second.reply);
  try {
    handIn("shown");
    await asked("shown", 1);
    assert.deepEqual(tasks("shown"), []);
    const { foreman } = shown("shown");
    assert.deepEqual(Object.keys(foreman), ["askedAt"]);
    assert.ok(Date.parse(foreman.askedAt));

    first.release();
    await until(() => tasks("shown")[0] === "implementer running" && !foremanRows("shown").length, "the worker alone");
    assert.equal(shown("shown").foreman, null);
    writeFileSync(release, "");

    await asked("shown", 2);
    assert.deepEqual(tasks("shown"), ["implementer passed"], wakeLog("shown"));
    assert.ok(Date.parse(shown("shown").foreman.askedAt) > Date.parse(foreman.askedAt));
  } finally {
    first.release();
    second.release();
    writeFileSync(release, "");
  }
  await settled("shown");
  assert.equal(shown("shown").foreman, null);
});

test("a failed foreman run is not shown", options, async () => {
  const answer = held<Call[]>([]);
  model.scripts.failing = () => answer.reply;
  try {
    handIn("failing");
    await asked("failing", 1);
    assert.ok(shown("failing").foreman);
  } finally {
    answer.release("fail");
  }
  await settled("failing");
  assert.equal(order("failing").state, "blocked", wakeLog("failing"));
  assert.equal(shown("failing").foreman, null);
});

test("a foreman whose wake was killed is not shown", options, async () => {
  const answer = held<Call[]>([]);
  let first = true;
  model.scripts.dead = () => {
    if (!first) return [];
    first = false;
    return answer.reply;
  };
  try {
    handIn("dead");
    await asked("dead", 1);
    assert.ok(shown("dead").foreman);
    await killWakes("dead");
    assert.equal(foremanRows("dead").length, 1);
    assert.equal(shown("dead").foreman, null);
  } finally {
    answer.release("fail");
  }
  await wake("dead");
  await settled("dead");
  assert.deepEqual(foremanRows("dead"), []);
});

test("a worker that cannot be started blocks the order", options, async () => {
  model.scripts.nostart = () => [add("implementer", brief()), startTask(1)];
  // The branch name is taken by a directory in the way, so wt cannot make the worktree.
  writeFileSync(`${repo}.churn-nostart`, "in the way");
  handIn("nostart");
  await settled("nostart");

  assert.equal(order("nostart").state, "blocked", wakeLog("nostart"));
  assert.deepEqual(attempts("nostart").map((a) => a.result), ["not_started"]);
  assert.equal(order("nostart").reason, attempts("nostart")[0].summary);
  assertStep("nostart", "fix", repairNext("nostart", "the factory, the worktree or the launcher"));
  assert.deepEqual(tasks("nostart"), ["implementer waiting"]);
});

test("a worker that exits before work spends no attempt, and waits for the owner", options, async () => {
  const script = "Do it.\n\nstub implementer/1:\nexit 3\nstub implementer/2:\nwrite fixed yes\nsay Did it.\\nCOMMIT: test: add fixed file\\nOUTCOME: done";
  model.scripts.unbegun = (prompt) => {
    if (prompt.includes("a new work order")) return [add("implementer", script), startTask(1)];
    return prompt.includes("the owner says") ? [startTask(1)] : [];
  };
  const path = join(repo, ".factory/factory.yaml");
  const before = readFileSync(path, "utf8");
  writeFileSync(path, before.replace("attempts: 2", "attempts: 1"));
  try {
    handIn("unbegun");
    await settled("unbegun");

    const [first, ...more] = attempts("unbegun");
    await finished(first.terminal);
    assert.deepEqual([first.result, more], ["not_started", []], wakeLog("unbegun"));
    assert.deepEqual(order("unbegun"), { state: "blocked", reason: first.summary });
    assert.deepEqual(tasks("unbegun"), ["implementer waiting"]);
    await wake("unbegun");
    assert.equal(attempts("unbegun").length, 1);
    assert.equal(model.prompts.unbegun!.length, 1);

    // The second script stands for the repaired worker.
    const said = churn(["say", "t/unbegun", "--text-file", file("repaired", "I repaired the worker.")]);
    assert.equal(said.status, 0, said.stderr);
    await settled("unbegun");

    assert.match(model.prompts.unbegun![1]!, /the owner says:\nI repaired the worker\./);
    assert.match(model.prompts.unbegun![1]!, /Task 1: implementer, waiting, attempts left: 1/);
    assert.deepEqual(tasks("unbegun"), ["implementer passed"], wakeLog("unbegun"));
    assert.deepEqual(attempts("unbegun").map((a) => [a.attempt_id, a.result, a.task_id]), [
      ["unbegun/implementer/1", "not_started", first.task_id],
      ["unbegun/implementer/2", "reported", first.task_id],
    ]);
  } finally {
    writeFileSync(path, before);
  }
});

test("slugs are made unique, and churn say is refused on a finished order", options, async () => {
  const first = handIn("same");
  await settled("same");
  const second = handIn("same");
  assert.deepEqual([first.slug, second.slug], ["same", "same-2"]);
  await settled("same-2");

  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { timeout: WAIT_LIMIT_MS });
  db.exec("UPDATE orders SET state = 'cancelled' WHERE slug = 'same'");
  db.close();
  const said = churn(["say", "t/same", "--text-file", file("late", "More.")]);
  assert.equal(said.status, 1);
  assert.match(said.stderr, /work order t\/same is cancelled/);
});

test("churn start refuses the foreman, and churn factories lists the user config", () => {
  const started = churn(["start", "foreman", "--brief", file("f.md", "x"), "--order", "f"]);
  assert.equal(started.status, 1);
  assert.match(started.stderr, /"foreman" is the foreman/);

  const curated = churn(["start", "curator", "--brief", file("c.md", "x"), "--order", "c"]);
  assert.equal(curated.status, 1);
  assert.match(curated.stderr, /"curator" is the curator/);

  const driven = churn(["start", "driver", "--brief", file("d.md", "x"), "--order", "d"]);
  assert.equal(driven.status, 1);
  assert.match(driven.stderr, /"driver" is the driver/);

  // Only here, so that the tests above cover a factory without a lead.
  mkdirSync(join(repo, ".factory/workers/lead"));
  writeFileSync(
    join(repo, ".factory/workers/lead/worker.md"),
    `---
description: The lead of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the lead of the test factory.
`,
  );
  const led = churn(["start", "lead", "--brief", file("l.md", "x"), "--order", "l"]);
  assert.equal(led.status, 1);
  assert.match(led.stderr, /"lead" is the lead/);

  configure(`factories:\n  - path: ${repo}\n`);
  const listed = churn(["factories", "--json"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), { factories: [{ repo, name: "repo" }] });
  configure();
});
