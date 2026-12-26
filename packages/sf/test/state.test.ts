import { git, hc, HOME, makeRepo, repo, root, SF_STATE_DIR, sf, TEST_LIMIT_MS, until, WAIT_LIMIT_MS } from "./env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";
import { blockOrder, createOrder, createRequest,finishRequest, nextEvent, openDb, setRunner, settleEvent } from "../src/db.ts";
import type { OrderDraft } from "../src/draft.ts";
import { pathsOfOrder, pathsOfRun, stateDirs } from "../src/state.ts";
import { fakeModel, withoutPi } from "./fake.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo({
  ...foremanFactory(),
  "src/a.ts": "export const answer = 42;\n",
  ".factory/workers/curator/worker.md": `---
description: The curator of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the curator of the test factory.
`,
});
const options = { skip: withoutPi, timeout: TEST_LIMIT_MS };

const project = (id: string) => join(SF_STATE_DIR!, "projects", id);

function rows(dir: string, sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(dir, "sf.sqlite"), { readOnly: true, timeout: WAIT_LIMIT_MS });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

const running = (command: string, slug: string) =>
  spawnSync("pgrep", ["-f", `main.ts ${command} t/${slug}$`]).status === 0;
const orderIn = (dir: string, slug: string) => rows(dir, "SELECT * FROM orders WHERE order_id = ?", `t/${slug}`)[0];
const unsettled = (dir: string, slug: string) =>
  rows(dir, "SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", `t/${slug}`).length;

function file(name: string, text: string) {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
}

function ran(args: string[]) {
  const result = sf(args);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

function seed(dir: string, factory: string, slug: string, repo = "/repo"): string {
  const db = openDb(join(dir, "sf.sqlite"));
  const { orderId } = createOrder(db, { factory, repo, slug, title: slug, goal: "g", direct: false, definitionHash: "h" });
  db.close();
  return orderId;
}

beforeEach(() => rmSync(SF_STATE_DIR!, { recursive: true, force: true }));

test("stateDirs lists the top directory, then each project's", () => {
  assert.deepEqual(stateDirs().map((paths) => paths.root), [SF_STATE_DIR]);

  for (const id of ["t", "u"]) mkdirSync(project(id), { recursive: true });
  writeFileSync(project("stray"), "");
  const [top, ...projects] = stateDirs().map((paths) => paths.root);
  assert.equal(top, SF_STATE_DIR);
  assert.deepEqual(projects.sort(), [project("t"), project("u")]);
});

test("pathsOfOrder finds the directory that holds the order", () => {
  const shared = seed(SF_STATE_DIR!, "t", "shared");
  assert.equal(pathsOfOrder(shared).root, SF_STATE_DIR);

  const own = seed(project("t"), "t", "own");
  assert.equal(pathsOfOrder(own).root, project("t"));
  assert.equal(pathsOfOrder(shared).root, SF_STATE_DIR);
});

test("pathsOfOrder refuses an unknown order and creates no database", () => {
  mkdirSync(project("t"), { recursive: true });
  assert.throws(() => pathsOfOrder("t/none"), { message: "no work order t/none" });
  for (const dir of [SF_STATE_DIR!, project("t")]) assert.equal(existsSync(join(dir, "sf.sqlite")), false);
});

test("pathsOfRun gives the directory that the run directory is inside", () => {
  for (const id of ["t", "tt"]) mkdirSync(project(id), { recursive: true });
  const run = (dir: string) => join(dir, "orders", "a", "attempts", "implementer-1");
  assert.equal(pathsOfRun(run(project("tt"))).root, project("tt"));
  assert.equal(pathsOfRun(run(SF_STATE_DIR!)).root, SF_STATE_DIR);
});

/** Seeds an order whose first event is settled, so that nothing wakes it. */
function quiet(dir: string, factory: string, slug: string, repo: string) {
  seed(dir, factory, slug, repo);
  const db = openDb(join(dir, "sf.sqlite"));
  settleEvent(db, nextEvent(db, `${factory}/${slug}`)!.eventId);
  db.close();
}

const listed = () =>
  Object.fromEntries(
    JSON.parse(ran(["roster", "--json"]).stdout).repos.map((r: any) => [r.repo, r.orders.map((o: any) => o.order)]),
  );

test("the roster lists the orders of every state directory, one entry per repository", () => {
  quiet(SF_STATE_DIR!, "s", "one", "/s");
  quiet(project("t"), "t", "two", "/t");
  quiet(project("u"), "u", "three", "/u");
  assert.deepEqual(listed(), { "/s": ["s/one"], "/t": ["t/two"], "/u": ["u/three"] });

  quiet(SF_STATE_DIR!, "t", "four", "/t");
  for (const [dir, slug, at] of [[project("t"), "two", "2026-01-01"], [SF_STATE_DIR!, "four", "2026-01-02"]]) {
    const db = openDb(join(dir!, "sf.sqlite"));
    db.prepare("UPDATE orders SET created_at = ? WHERE slug = ?").run(at!, slug!);
    db.close();
  }
  assert.deepEqual(listed(), { "/s": ["s/one"], "/t": ["t/four", "t/two"], "/u": ["u/three"] });
});

test("reconcile wakes an order kept in a project directory", options, async () => {
  const own = project("t");
  seed(own, "t", "lost", join(root, "no-such-repo"));

  ran(["reconcile"]);
  await until(() => orderIn(own, "lost").state === "blocked" && !running("wake-run", "lost"), "the order to block");
  assert.ok(existsSync(join(own, "orders/lost/wake.log")));
  assert.ok(!existsSync(join(SF_STATE_DIR!, "orders/lost")));
});

test("the roster creates no database", () => {
  mkdirSync(project("t"), { recursive: true });
  assert.deepEqual(JSON.parse(ran(["roster", "--json"]).stdout), { repos: [] });
  assert.equal(existsSync(join(project("t"), "sf.sqlite")), false);
});

test("a work order kept in a project directory runs to merged", options, async () => {
  const model = await fakeModel(SF_STATE_DIR!, HOME!);
  const own = project("t");
  const db = openDb(join(own, "sf.sqlite"));
  createOrder(db, { factory: "t", repo, slug: "kept", title: "kept", goal: "g", direct: true, definitionHash: "h" });
  db.close();

  const brief = "Do it.\n\nstub:\nwrite fixed yes\nsf check\nsay Did it.\\nOUTCOME: done";
  model.scripts.kept = (prompt) => {
    if (prompt.includes("a new work order")) return [["block", { reason: "Which way?" }]];
    if (!prompt.includes("the owner says:")) return [];
    return [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]];
  };
  const wakeLog = () => readFileSync(join(own, "orders/kept/wake.log"), "utf8");

  ran(["wake", "t/kept"]);
  await until(() => orderIn(own, "kept").state === "blocked" && !running("wake-run", "kept"), "the order to block");
  assert.equal(orderIn(own, "kept").reason, "Which way?");

  ran(["say", "t/kept", "--text-file", file("answer", "This way.")]);
  // The order of the reads matters: an attempt's end changes its task and adds its event in one step.
  await until(
    () =>
      rows(own, "SELECT state FROM tasks WHERE order_id = 't/kept'")[0]?.state === "passed" &&
      unsettled(own, "kept") === 0 &&
      !running("wake-run", "kept"),
    "the task to pass",
  );

  const [attempt, ...others] = rows(own, "SELECT * FROM attempts WHERE order_id = 't/kept'");
  assert.equal(others.length, 0, wakeLog());
  assert.equal(attempt.run_dir, join(own, "orders/kept/attempts/implementer-1"));
  assert.ok(existsSync(attempt.run_dir));
  assert.equal((await hc.get(attempt.terminal))?.labels["sf.state"], own);

  writeFileSync(join(repo, "elsewhere"), "x\n");
  git(repo, "add", "elsewhere");
  git(repo, "commit", "-q", "-m", "main: elsewhere");
  ran(["merge", "t/kept"]);
  await until(() => !running("merge-run", "kept"), "the merge");

  const merged = orderIn(own, "kept");
  assert.equal(merged.state, "merged", readFileSync(join(own, "orders/kept/merge.log"), "utf8"));
  assert.equal(merged.merged_commit, git(repo, "rev-parse", "main"));
  const proofs = rows(own, "SELECT * FROM proofs WHERE order_id = 't/kept'");
  assert.ok(proofs.some((proof) => proof.commit_sha === merged.merged_commit && proof.passed === 1));
  for (const proof of proofs) assert.ok(proof.log_path.startsWith(own + sep), proof.log_path);

  assert.ok(existsSync(join(own, "orders/kept/foreman")));
  for (const name of ["pi-cwd", "bin/sf"]) assert.ok(existsSync(join(SF_STATE_DIR!, name)), name);
  for (const name of ["pi-agent", "pi-cwd", "bin"]) assert.ok(!existsSync(join(own, name)), name);
  const exported = readFileSync(join(SF_STATE_DIR!, "bin/sf"), "utf8")
    .split("\n")
    .find((line) => line.startsWith("export SF_STATE_DIR="));
  assert.equal(exported?.replaceAll("'", ""), `export SF_STATE_DIR=${SF_STATE_DIR}`);

  assert.ok(!existsSync(join(SF_STATE_DIR!, "orders/kept")));
  if (existsSync(join(SF_STATE_DIR!, "sf.sqlite"))) {
    for (const table of ["orders", "tasks", "attempts", "proofs", "events"]) {
      assert.deepEqual(rows(SF_STATE_DIR!, `SELECT * FROM ${table} WHERE order_id = 't/kept'`), [], table);
    }
  }
});

test("sf release releases an order in the directory that holds it", () => {
  const own = project("t");
  const orderId = seed(own, "t", "held");
  const db = openDb(join(own, "sf.sqlite"));
  blockOrder(db, orderId, "stuck");
  db.close();

  ran(["release", orderId]);
  assert.equal(orderIn(own, "held").owner_released, 1);
  assert.equal(existsSync(join(SF_STATE_DIR!, "sf.sqlite")), false);
});

test("sf lead-run frees the orders kept in a project directory", options, async () => {
  const own = project("t");
  const gone = join(root, "no-such-repo");
  const db = openDb(join(own, "sf.sqlite"));
  createOrder(db, {
    factory: "t", repo: gone, slug: "waiting", title: "waiting", goal: "g", direct: false, definitionHash: "h",
    leadPid: process.pid,
  });
  db.close();

  const result = sf(["lead-run", gone]);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(orderIn(own, "waiting").lead_pid, null);
  await until(() => orderIn(own, "waiting").state === "blocked" && !running("wake-run", "waiting"), "the wake to end");
  assert.ok(existsSync(join(own, "orders/waiting/wake.log")));
  assert.equal(existsSync(join(SF_STATE_DIR!, "sf.sqlite")), false);
});

/** A request that a run has left `asked`. */
function seedRequest(dir: string, text: string, repo: string): string {
  const db = openDb(join(dir, "sf.sqlite"));
  const id = createRequest(db, { repo, text });
  finishRequest(db, id, {
    kind: "questions",
    questions: [{ field: "name", question: "Which name?", options: ["a", "b"], default: "a", blocks: true }],
  });
  db.close();
  return id;
}

const requests = () => JSON.parse(ran(["curate", "list", "--json"]).stdout).requests as any[];

test("the list of requests covers every state directory, newest first", () => {
  const dirs = [project("t"), SF_STATE_DIR!, project("u")];
  const ids = dirs.map((dir, i) => {
    const id = seedRequest(dir, `request ${i}`, "/repo");
    const db = openDb(join(dir, "sf.sqlite"));
    db.prepare("UPDATE requests SET created_at = ? WHERE request_id = ?").run(`2026-01-0${3 - i}`, id);
    db.close();
    return id;
  });
  assert.deepEqual(requests().map((request) => request.request), ids);

  const db = openDb(join(project("u"), "sf.sqlite"));
  const killed = createRequest(db, { repo: "/repo", text: "killed" });
  setRunner(db, killed, spawnSync("true").pid!);
  db.close();
  const { state, reason } = requests().find((request) => request.request === killed);
  assert.deepEqual({ state, reason }, { state: "failed", reason: "the curator's run ended without a result" });
});

test("a request kept in a project directory is answered and handed in there", options, async () => {
  const model = await fakeModel(SF_STATE_DIR!, HOME!);
  const own = project("t");
  const id = seedRequest(own, "Change the answer.", repo);
  const draft: OrderDraft = {
    title: "Change the answer",
    kind: "fix",
    need: "The answer is wrong.",
    evidence: [{ claim: "The answer is 42.", file: "src/a.ts", quote: "export const answer = 42;" }],
    outcome: [{ id: "o1", text: "The answer is 43." }],
    acceptance: [{ outcome: "o1", check: "inspect", where: "src/a.ts", shows: "43" }],
    scope: { change: ["src/a.ts"], add: ["new.ts"], leave: [] },
    decisions: { follows: [], needs_adr: null },
    // With a guess, so that it waits for the owner.
    assumptions: [{ field: "scope.add", kind: "internal", text: "A new file holds it." }],
    decided: [],
  };
  // The curator's prompt names no work order.
  model.scripts[""] = () => [["propose_order", draft]];
  const state = () => requests().find((request) => request.request === id).state;

  ran(["curate", "answer", id, "--text-file", file("answer", "43")]);
  await until(() => state() === "drafted", "the draft");
  const [made] = JSON.parse(ran(["curate", "hand-in", id]).stdout).orders;
  assert.equal(made.order, `t/${made.slug}`);
  await until(() => orderIn(own, made.slug).state === "blocked" && !running("wake-run", made.slug), "the order to block");

  assert.ok(existsSync(join(own, "orders", made.slug, "wake.log")));
  for (const name of ["curate.log", "runs"]) assert.ok(existsSync(join(own, "requests", id, name)), name);
  assert.ok(!existsSync(join(own, "pi-agent")));
  assert.ok(!existsSync(join(SF_STATE_DIR!, "requests", id)));
  if (existsSync(join(SF_STATE_DIR!, "sf.sqlite"))) {
    assert.deepEqual(rows(SF_STATE_DIR!, "SELECT 1 FROM requests WHERE request_id = ?", id), []);
    assert.equal(orderIn(SF_STATE_DIR!, made.slug), undefined);
  }
});

test("an unknown request is neither answered nor handed in", () => {
  for (const args of [["answer", "nope", "--text-file", file("answer", "43")], ["hand-in", "nope"]]) {
    const result = sf(["curate", ...args]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "no request nope");
  }
});

test("a new order goes to the shared database although the project has its own", options, async () => {
  await fakeModel(SF_STATE_DIR!, HOME!);
  const own = project("t");
  openDb(join(own, "sf.sqlite")).close();

  ran(["order", "--title", "other", "--goal-file", file("goal", "The goal.\n"), "--direct"]);
  assert.ok(orderIn(SF_STATE_DIR!, "other"));
  assert.equal(orderIn(own, "other"), undefined);
  await until(() => orderIn(SF_STATE_DIR!, "other").state === "blocked" && !running("wake-run", "other"), "the first wake");

  const { event } = JSON.parse(ran(["say", "t/other", "--text-file", file("more", "More.")]).stdout);
  assert.equal(rows(SF_STATE_DIR!, "SELECT 1 FROM events WHERE event_id = ?", event).length, 1);
  assert.deepEqual(rows(own, "SELECT * FROM events"), []);
  await until(
    () => unsettled(SF_STATE_DIR!, "other") === 0 && !running("wake-run", "other"),
    "the wake of the reply",
  );
});
