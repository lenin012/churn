import { git, hc, HOME, makeRepo, repo, root, CHURN_STATE_DIR, churn, TEST_LIMIT_MS, until, WAIT_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, type TestContext } from "node:test";
import {
  addTask, blockOrder, createOrder, createRequest, type Db, discardRequest, finishRequest, handIn as handInRequest,
  nextEvent, openDb, setMerged, setRunner, settleEvent, transaction,
} from "../../src/db.ts";
import type { OrderDraft } from "../../src/draft.ts";
import { pathsOfOrder, pathsOfRun, stateDirs } from "../../src/state.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { exited, landed, requestEnded, requestRow, waking } from "../wait-state.ts";

const files = foremanFactory();
// The check waits while this file exists, which holds the only worker.
const hold = join(root, "hold");
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!
  .replace("attempts: 2\n", "attempts: 2\n    workers: 1\n")
  .replace('fixed: { run: "', `fixed: { run: "while test -e ${hold}; do sleep 0.1; done; `);
makeRepo({
  ...files,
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
const options = { timeout: TEST_LIMIT_MS };

const project = (id: string) => join(CHURN_STATE_DIR!, "projects", id);

function rows(dir: string, sql: string, ...values: string[]): any[] {
  const db = new DatabaseSync(join(dir, "churn.sqlite"), { readOnly: true, timeout: WAIT_LIMIT_MS });
  try {
    return db.prepare(sql).all(...values).map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

const orderIn = (dir: string, slug: string, factory = "t") =>
  rows(dir, "SELECT * FROM orders WHERE order_id = ?", `${factory}/${slug}`)[0];
const unsettled = (dir: string, slug: string, factory = "t") =>
  rows(dir, "SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", `${factory}/${slug}`).length;

function file(name: string, text: string) {
  const path = join(root, name);
  writeFileSync(path, text);
  return path;
}

function ran(args: string[]) {
  const result = churn(args);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

function seed(dir: string, factory: string, slug: string, repo = "/repo"): string {
  const db = openDb(join(dir, "churn.sqlite"));
  const { orderId } = createOrder(db, { factory, repo, slug, title: slug, goal: "g", direct: false, definitionHash: "h" });
  db.close();
  return orderId;
}

beforeEach(() => rmSync(CHURN_STATE_DIR!, { recursive: true, force: true }));

test("stateDirs lists the top directory, then each project's", () => {
  assert.deepEqual(stateDirs().map((paths) => paths.root), [CHURN_STATE_DIR]);

  for (const id of ["t", "u"]) mkdirSync(project(id), { recursive: true });
  writeFileSync(project("stray"), "");
  const [top, ...projects] = stateDirs().map((paths) => paths.root);
  assert.equal(top, CHURN_STATE_DIR);
  assert.deepEqual(projects.sort(), [project("t"), project("u")]);
});

test("pathsOfOrder finds the directory that holds the order", () => {
  const shared = seed(CHURN_STATE_DIR!, "t", "shared");
  assert.equal(pathsOfOrder(shared).root, CHURN_STATE_DIR);

  const own = seed(project("t"), "t", "own");
  assert.equal(pathsOfOrder(own).root, project("t"));
  assert.equal(pathsOfOrder(shared).root, CHURN_STATE_DIR);
});

test("pathsOfOrder refuses an unknown order and creates no database", () => {
  mkdirSync(project("t"), { recursive: true });
  assert.throws(() => pathsOfOrder("t/none"), { message: "no work order t/none" });
  for (const dir of [CHURN_STATE_DIR!, project("t")]) assert.equal(existsSync(join(dir, "churn.sqlite")), false);
});

test("pathsOfRun gives the directory that the run directory is inside", () => {
  for (const id of ["t", "tt"]) mkdirSync(project(id), { recursive: true });
  const run = (dir: string) => join(dir, "orders", "a", "attempts", "implementer-1");
  assert.equal(pathsOfRun(run(project("tt"))).root, project("tt"));
  assert.equal(pathsOfRun(run(CHURN_STATE_DIR!)).root, CHURN_STATE_DIR);
});

const rosterOrder = (order: string) =>
  JSON.parse(ran(["roster", "--json"]).stdout).repos.flatMap((r: any) => r.orders).find((o: any) => o.order === order);

/** Seeds an order whose first event is settled, so that nothing wakes it. */
function quiet(dir: string, factory: string, slug: string, repo: string) {
  seed(dir, factory, slug, repo);
  const db = openDb(join(dir, "churn.sqlite"));
  settleEvent(db, nextEvent(db, `${factory}/${slug}`)!.eventId);
  db.close();
}

const listed = () =>
  Object.fromEntries(
    JSON.parse(ran(["roster", "--json"]).stdout).repos.map((r: any) => [r.repo, r.orders.map((o: any) => o.order)]),
  );

test("the roster lists the orders of every state directory, one entry per repository", () => {
  quiet(CHURN_STATE_DIR!, "s", "one", "/s");
  quiet(project("t"), "t", "two", "/t");
  quiet(project("u"), "u", "three", "/u");
  assert.deepEqual(listed(), { "/s": ["s/one"], "/t": ["t/two"], "/u": ["u/three"] });

  quiet(CHURN_STATE_DIR!, "t", "four", "/t");
  for (const [dir, slug, at] of [[project("t"), "two", "2026-01-01"], [CHURN_STATE_DIR!, "four", "2026-01-02"]]) {
    const db = openDb(join(dir!, "churn.sqlite"));
    db.prepare("UPDATE orders SET created_at = ? WHERE slug = ?").run(at!, slug!);
    db.close();
  }
  assert.deepEqual(listed(), { "/s": ["s/one"], "/t": ["t/four", "t/two"], "/u": ["u/three"] });
});

test("reconcile wakes an order kept in a project directory", options, async () => {
  const own = project("t");
  seed(own, "t", "lost", join(root, "no-such-repo"));

  ran(["reconcile"]);
  await until(() => orderIn(own, "lost").state === "blocked" && !waking("t/lost", own), "the order to block");
  assert.ok(existsSync(join(own, "orders/lost/wake.log")));
  assert.ok(!existsSync(join(CHURN_STATE_DIR!, "orders/lost")));

  const raw = orderIn(own, "lost").reason as string;
  const { reason, ownerAction } = rosterOrder("t/lost");
  assert.match(raw, /^foreman failed: /);
  assert.deepEqual(ownerAction, { kind: "fix" });
  assert.ok(reason.startsWith(raw.trimEnd()), reason);
  assert.ok(reason.endsWith("To resume, say what you did in a file, then run `churn say t/lost --text-file <file>`"), reason);
  assert.match(reason, /Repair what stopped the foreman, such as the factory/);
});

test("the roster creates no database", () => {
  mkdirSync(project("t"), { recursive: true });
  assert.deepEqual(JSON.parse(ran(["roster", "--json"]).stdout), { repos: [] });
  assert.equal(existsSync(join(project("t"), "churn.sqlite")), false);
});

const AT = "2026-01-01T00:00:00.000Z";

function withDb<T>(dir: string, run: (db: Db) => T): T {
  const db = openDb(join(dir, "churn.sqlite"));
  try {
    return run(db);
  } finally {
    db.close();
  }
}

function order(db: Db, slug: string) {
  return createOrder(db, { factory: "t", repo: "/repo", slug, title: slug, goal: "g", direct: true, definitionHash: "h" })
    .orderId;
}

const task = (db: Db, orderId: string) => addTask(db, orderId, { role: "implementer", brief: "# Do it\n\nmore", checks: [] });

/** An attempt that has ended, with the event of its end, so that reconcile leaves it alone. */
function ended(db: Db, orderId: string, n: number, id: string, summary = "Did it.") {
  db.prepare(
    `INSERT INTO attempts (attempt_id, order_id, task_id, starter_pid, run_dir, result, outcome, summary, minutes,
       started_at, ended_at, head_commit)
     VALUES (?, ?, ?, 1, '/run', 'reported', 'done', ?, 1, ?, ?, 'abcdef0123456789')`,
  ).run(id, orderId, `${orderId}#${n}`, summary, AT, AT);
  db.prepare(
    "INSERT INTO events (event_id, order_id, kind, payload, created_at, settled_at) VALUES (?, ?, 'attempt_ended', '{}', ?, ?)",
  ).run(`ended:${id}`, orderId, AT, AT);
}

/** Settles every event and starts nothing, so that the roster wakes no order. */
const still = (db: Db) => db.exec("UPDATE events SET settled_at = created_at; DELETE FROM queued_starts");

const read = (...args: string[]) => JSON.parse(ran(["roster", "--json", ...args]).stdout);

function drafted(db: Db, text: string) {
  const id = createRequest(db, { repo: "/repo", text });
  db.prepare("UPDATE requests SET state = 'drafted' WHERE request_id = ?").run(id);
  return id;
}

const draftOrder = (id: string, after: string[] = []) =>
  ({ id, title: id, slug: id, goal: "g", after, kind: "fix" as const, need: "n", files: [] });

/** Hands the request in as a feature of the slices `s1` and `s2` and the order that lands it. */
function handInFeature(db: Db, requestId: string) {
  const brief = { need: "n", decisions: { follows: [], needs_adr: null }, assumptions: [], slices: [], settled: [] };
  const landing = { title: "Land", slug: "land", goal: "g", brief: "b", role: "implementer", checks: [], files: [] };
  return handInRequest(
    db, requestId, { id: "t", hash: "h" }, () => [draftOrder("s1"), draftOrder("s2", ["s1"])],
    () => ({ title: "Feature", target: "churn-feature/feature", brief, landing }),
  );
}

test("the default roster keeps every field of a finished order", () => {
  withDb(CHURN_STATE_DIR!, (db) => {
    const id = order(db, "done");
    task(db, id);
    ended(db, id, 1, "done/implementer/1", "x".repeat(2000));
    db.exec(`UPDATE tasks SET state = 'passed';
      UPDATE orders SET state = 'merged', branch = 'churn/done', merged_commit = 'abcdef0123456789',
        created_at = '${AT}', updated_at = '${AT}';
      UPDATE events SET created_at = '${AT}'`);
    still(db);
  });

  assert.deepEqual(read(), {
    repos: [{
      repo: "/repo",
      name: "repo",
      running: 0,
      orders: [{
        order: "t/done",
        slug: "done",
        title: "done",
        state: "merged",
        lane: null,
        reason: null,
        ownerAction: null,
        hold: null,
        allowanceHold: null,
        branch: "churn/done",
        mergeable: false,
        queued: false,
        waitsFor: [],
        merge: null,
        linePlace: null,
        mergeFailure: null,
        unreadReply: false,
        foreman: null,
        mergedCommit: "abcdef0",
        updatedAt: AT,
        tasks: [{
          n: 1,
          role: "implementer",
          title: "Do it",
          state: "passed",
          attempts: [{
            attempt: "done/implementer/1",
            terminal: null,
            result: "reported",
            stoppedBy: null,
            outcome: "done",
            summary: "x".repeat(2000),
            changedLines: null,
            minutes: 1,
            startedAt: AT,
            endedAt: AT,
            headCommit: "abcdef0",
          }],
          proofs: [],
        }],
      }],
    }],
  });
});

test("the short roster cuts down only merged and cancelled orders", () => {
  withDb(CHURN_STATE_DIR!, (db) => {
    const open = order(db, "open");
    task(db, open);
    db.exec("UPDATE tasks SET state = 'running'");
    const merged = order(db, "merged");
    task(db, merged);
    task(db, merged);
    ended(db, merged, 1, "merged/implementer/1");
    ended(db, merged, 1, "merged/implementer/2");
    ended(db, merged, 2, "merged/implementer/3");
    setMerged(db, merged, "abcdef0123456789");
    still(db);
  });
  mkdirSync(project("t"), { recursive: true });
  withDb(project("t"), (db) => {
    blockOrder(db, order(db, "blocked"), "stuck");
    const cancelled = order(db, "cancelled");
    task(db, cancelled);
    db.prepare("UPDATE orders SET state = 'cancelled' WHERE order_id = ?").run(cancelled);

    const [s1] = handInFeature(db, drafted(db, "feature"));
    setMerged(db, s1!.orderId, "abcdef0123456789");
    still(db);
  });

  const full = read();
  const short = read("--short");

  const ids = (found: any) => ({
    ...found,
    repos: found.repos.map((r: any) => ({ ...r, orders: r.orders.map((o: any) => o.order) })),
  });
  assert.deepEqual(ids(short), ids(full));
  assert.equal(short.repos[0].running, 1);
  assert.equal(short.repos[0].features.length, 1);

  const records = (found: any) => new Map<string, any>(found.repos[0].orders.map((o: any) => [o.order, o]));
  const [fulls, shorts] = [records(full), records(short)];
  for (const id of ["t/open", "t/blocked", "t/s2", "t/land"]) assert.deepEqual(shorts.get(id), fulls.get(id), id);
  for (const [id, attemptCount] of [["t/merged", 3], ["t/cancelled", 0], ["t/s1", 0]] as const) {
    const { slug, title, state, lane, mergedCommit, updatedAt, unreadReply } = fulls.get(id);
    assert.deepEqual(
      shorts.get(id),
      { order: id, slug, title, state, lane, mergedCommit, updatedAt, unreadReply, attemptCount },
      id,
    );
  }
});

test("the roster gives one order's full record by its exact ID", () => {
  mkdirSync(project("t"), { recursive: true });
  withDb(project("t"), (db) => {
    const id = order(db, "detail");
    task(db, id);
    ended(db, id, 1, "detail/implementer/1");
    setMerged(db, id, "abcdef0123456789");
    still(db);
  });

  assert.deepEqual(read("--order", "t/detail"), rosterOrder("t/detail"));
  for (const args of [
    ["--order", "t/none"],
    ["--order", "detail"],
    ["--order", "t/det"],
    ["--order", ""],
    ["--order"],
    ["--short", "--order", "t/detail"],
  ]) {
    const result = churn(["roster", "--json", ...args]);
    assert.deepEqual([result.status, result.stdout], [1, ""], args.join(" "));
  }
  assert.equal(churn(["reconcile", "--short"]).status, 1);
});

test("the short roster of a long history is small", () => {
  withDb(CHURN_STATE_DIR!, (db) => {
    transaction(db, () => {
      for (let i = 0; i < 300; i++) {
        const id = order(db, `old-${i}`);
        task(db, id);
        ended(db, id, 1, `old-${i}/implementer/1`, "x".repeat(20_000));
        setMerged(db, id, "abcdef0123456789");
      }
      db.exec("UPDATE tasks SET state = 'passed'");
      still(db);
    });
  });

  const { stdout } = ran(["roster", "--json", "--short"]);
  const orders = JSON.parse(stdout).repos.flatMap((r: any) => r.orders);
  assert.equal(orders.length, 300);
  assert.ok(orders.every((o: any) => o.attemptCount === 1));
  assert.ok(Buffer.byteLength(stdout) < 200_000, `${Buffer.byteLength(stdout)} bytes`);
});

test("the default list of requests keeps every field of a handed-in request", () => {
  const id = seedRequest(CHURN_STATE_DIR!, "Change it.", "/repo");
  withDb(CHURN_STATE_DIR!, (db) => {
    db.prepare("INSERT INTO request_entries (request_id, kind, body, at) VALUES (?, 'order', ?, ?)")
      .run(id, JSON.stringify({ order: { title: "Change it" } }), AT);
    db.exec(`UPDATE request_entries SET at = '${AT}';
      UPDATE requests SET state = 'handed_in', created_at = '${AT}', updated_at = '${AT}'`);
  });

  assert.deepEqual(JSON.parse(ran(["curate", "list", "--json"]).stdout), {
    requests: [{
      request: id,
      repo: "/repo",
      name: "repo",
      text: "Change it.",
      state: "handed_in",
      origin: "owner",
      assumeDefaults: false,
      reason: null,
      lane: null,
      createdAt: AT,
      updatedAt: AT,
      entries: [
        {
          kind: "questions",
          questions: [{ field: "name", question: "Which name?", options: ["a", "b"], default: "a", blocks: true }],
          at: AT,
        },
        { kind: "order", order: { title: "Change it" }, at: AT },
      ],
    }],
  });
});

test("the short list of requests cuts down only handed-in and discarded ones", () => {
  const asked = seedRequest(CHURN_STATE_DIR!, "asked", "/repo");
  const [running, single] = withDb(CHURN_STATE_DIR!, (db) => {
    const running = createRequest(db, { repo: "/repo", text: "running" });
    order(db, "taken");
    const single = drafted(db, "single");
    handInRequest(db, single, { id: "t", hash: "h" }, () => [draftOrder("taken")]);
    still(db);
    return [running, single];
  });
  mkdirSync(project("t"), { recursive: true });
  const [plain, failed, discarded, feature, unlinked] = withDb(project("t"), (db) => {
    const plain = drafted(db, "drafted");
    const failed = drafted(db, "failed");
    db.prepare("UPDATE requests SET state = 'failed', reason = 'r' WHERE request_id = ?").run(failed);
    const discarded = drafted(db, "discarded");
    discardRequest(db, discarded);
    const feature = drafted(db, "feature");
    handInFeature(db, feature);
    const unlinked = drafted(db, "unlinked");
    db.prepare("UPDATE requests SET state = 'handed_in' WHERE request_id = ?").run(unlinked);
    still(db);
    return [plain, failed, discarded, feature, unlinked];
  });

  const full = requests();
  const short = JSON.parse(ran(["curate", "list", "--json", "--short"]).stdout).requests as any[];
  assert.deepEqual(short.map((r) => r.request), full.map((r) => r.request));
  assert.equal(short.length, 8);

  const fulls = new Map(full.map((r) => [r.request, r]));
  const shorts = new Map(short.map((r) => [r.request, r]));
  for (const id of [running!, asked, plain!, failed!]) assert.deepEqual(shorts.get(id), fulls.get(id), id);
  assert.deepEqual(
    [running!, asked, plain!, failed!].map((id) => shorts.get(id).state),
    ["running", "asked", "drafted", "failed"],
  );
  for (const [id, state, orderIds] of [
    [single!, "handed_in", ["t/taken-2"]],
    [feature!, "handed_in", ["t/land", "t/s1", "t/s2"]],
    [unlinked!, "handed_in", undefined],
    [discarded!, "discarded", undefined],
  ] as const) {
    const { repo, origin, createdAt } = fulls.get(id);
    const found = shorts.get(id);
    assert.deepEqual(
      { ...found, ...(found.orderIds && { orderIds: found.orderIds.toSorted() }) },
      { request: id, repo, state, origin, createdAt, ...(orderIds && { orderIds }) },
      id,
    );
  }
});

test("the list of requests gives one request's full record by its exact ID", () => {
  mkdirSync(project("t"), { recursive: true });
  const id = withDb(project("t"), (db) => {
    const id = drafted(db, "detail");
    handInRequest(db, id, { id: "t", hash: "h" }, () => [draftOrder("detail")]);
    still(db);
    return id;
  });

  const one = JSON.parse(ran(["curate", "list", "--json", "--request", id]).stdout);
  assert.deepEqual(one, requests()[0]);
  for (const args of [
    ["--request", "none"],
    ["--request", id.slice(0, 8)],
    ["--request", ""],
    ["--request"],
    ["--short", "--request", id],
  ]) {
    const result = churn(["curate", "list", "--json", ...args]);
    assert.deepEqual([result.status, result.stdout], [1, ""], args.join(" "));
  }
  assert.equal(churn(["roster", "--json", "--request", id]).status, 1);
});

test("a work order kept in a project directory runs to merged", options, async () => {
  const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
  const own = project("t");
  const db = openDb(join(own, "churn.sqlite"));
  createOrder(db, { factory: "t", repo, slug: "kept", title: "kept", goal: "g", direct: true, definitionHash: "h" });
  db.close();

  const brief = "Do it.\n\nstub:\nwrite fixed yes\nchurn check\nsay Did it.\\nCOMMIT: fix: write fixed marker\\nOUTCOME: done";
  model.scripts.kept = (prompt) => {
    if (prompt.includes("a new work order")) return [["block", { reason: "Which way?" }]];
    if (!prompt.includes("the owner says:")) return [];
    return [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]];
  };
  const wakeLog = () => readFileSync(join(own, "orders/kept/wake.log"), "utf8");

  ran(["wake", "t/kept"]);
  await until(() => orderIn(own, "kept").state === "blocked" && !waking("t/kept", own), "the order to block");
  assert.equal(orderIn(own, "kept").reason, "Which way?");
  // Stored with the block, so another process reads the same step.
  assert.equal(JSON.parse(orderIn(own, "kept").owner_action).action.kind, "reply");
  assert.deepEqual(rosterOrder("t/kept").ownerAction, { kind: "reply" });
  assert.equal(
    rosterOrder("t/kept").reason,
    "Which way? Put your answer or direction in a file, then run `churn say t/kept --text-file <file>`",
  );

  ran(["say", "t/kept", "--text-file", file("answer", "This way.")]);
  // The order of the reads matters: an attempt's end changes its task and adds its event in one step.
  await until(
    () =>
      rows(own, "SELECT state FROM tasks WHERE order_id = 't/kept'")[0]?.state === "passed" &&
      unsettled(own, "kept") === 0 &&
      !waking("t/kept", own),
    "the task to pass",
  );

  const [attempt, ...others] = rows(own, "SELECT * FROM attempts WHERE order_id = 't/kept'");
  assert.equal(others.length, 0, wakeLog());
  assert.equal(attempt.run_dir, join(own, "orders/kept/attempts/implementer-1"));
  assert.ok(existsSync(attempt.run_dir));
  assert.equal((await hc.get(attempt.terminal))?.labels["churn.state"], own);

  writeFileSync(join(repo, "elsewhere"), "x\n");
  git(repo, "add", "elsewhere");
  git(repo, "commit", "-q", "-m", "main: elsewhere");
  ran(["merge", "t/kept"]);
  await until(() => landed("t/kept", own), "the merge");

  const merged = orderIn(own, "kept");
  assert.equal(merged.state, "merged", readFileSync(join(own, "orders/kept/merge.log"), "utf8"));
  assert.deepEqual([merged.reason, merged.owner_action], [null, null]);
  assert.deepEqual([rosterOrder("t/kept").reason, rosterOrder("t/kept").ownerAction], [null, null]);
  assert.equal(merged.merged_commit, git(repo, "rev-parse", "main"));
  const proofs = rows(own, "SELECT * FROM proofs WHERE order_id = 't/kept'");
  assert.ok(proofs.some((proof) => proof.commit_sha === merged.merged_commit && proof.passed === 1));
  for (const proof of proofs) assert.ok(proof.log_path.startsWith(own + sep), proof.log_path);

  assert.ok(existsSync(join(own, "orders/kept/foreman")));
  for (const name of ["pi-cwd", "bin/churn"]) assert.ok(existsSync(join(CHURN_STATE_DIR!, name)), name);
  for (const name of ["pi-agent", "pi-cwd", "bin"]) assert.ok(!existsSync(join(own, name)), name);
  const exported = readFileSync(join(CHURN_STATE_DIR!, "bin/churn"), "utf8")
    .split("\n")
    .find((line) => line.startsWith("export CHURN_STATE_DIR="));
  assert.equal(exported?.replaceAll("'", ""), `export CHURN_STATE_DIR=${CHURN_STATE_DIR}`);

  assert.ok(!existsSync(join(CHURN_STATE_DIR!, "orders/kept")));
  if (existsSync(join(CHURN_STATE_DIR!, "churn.sqlite"))) {
    for (const table of ["orders", "tasks", "attempts", "proofs", "events"]) {
      assert.deepEqual(rows(CHURN_STATE_DIR!, `SELECT * FROM ${table} WHERE order_id = 't/kept'`), [], table);
    }
  }
});

test("churn release releases an order in the directory that holds it", () => {
  const own = project("t");
  const orderId = seed(own, "t", "held");
  const db = openDb(join(own, "churn.sqlite"));
  blockOrder(db, orderId, "stuck");
  db.close();

  assert.deepEqual(JSON.parse(ran(["release", orderId]).stdout), {
    order: orderId,
    slug: "held",
    releasedHold: null,
    removedLeadWaits: [],
    remaining: [{ order: orderId, why: "stuck", next: null }],
  });
  assert.equal(orderIn(own, "held").owner_released, 1);
  assert.equal(existsSync(join(CHURN_STATE_DIR!, "churn.sqlite")), false);
});

test("churn lead-run frees the orders kept in a project directory", options, async () => {
  const own = project("t");
  const gone = join(root, "no-such-repo");
  const db = openDb(join(own, "churn.sqlite"));
  createOrder(db, {
    factory: "t", repo: gone, slug: "waiting", title: "waiting", goal: "g", direct: false, definitionHash: "h",
    leadPid: process.pid,
  });
  db.close();

  const result = churn(["lead-run", gone]);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(orderIn(own, "waiting").lead_pid, null);
  await until(() => orderIn(own, "waiting").state === "blocked" && !waking("t/waiting", own), "the wake to end");
  assert.ok(existsSync(join(own, "orders/waiting/wake.log")));
  assert.equal(existsSync(join(CHURN_STATE_DIR!, "churn.sqlite")), false);
});

/** A request that a run has left `asked`. */
function seedRequest(dir: string, text: string, repo: string): string {
  const db = openDb(join(dir, "churn.sqlite"));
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
  const dirs = [project("t"), CHURN_STATE_DIR!, project("u")];
  const ids = dirs.map((dir, i) => {
    const id = seedRequest(dir, `request ${i}`, "/repo");
    const db = openDb(join(dir, "churn.sqlite"));
    db.prepare("UPDATE requests SET created_at = ? WHERE request_id = ?").run(`2026-01-0${3 - i}`, id);
    db.close();
    return id;
  });
  assert.deepEqual(requests().map((request) => request.request), ids);

  const db = openDb(join(project("u"), "churn.sqlite"));
  const killed = createRequest(db, { repo: "/repo", text: "killed" });
  setRunner(db, killed, spawnSync("true").pid!);
  db.close();
  const { state, reason } = requests().find((request) => request.request === killed);
  assert.deepEqual({ state, reason }, { state: "failed", reason: "the curator's run ended without a result" });
});

/** The curator too is the stand-in, for this test. */
function standInCurator(t: TestContext) {
  process.env.CHURN_PI = process.env.CHURN_TEST_FOREMAN_PI;
  t.after(() => delete process.env.CHURN_PI);
}

test("a request kept in a project directory is answered and handed in there", options, async (t) => {
  const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
  standInCurator(t);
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
  await until(() => requestEnded(id, own), "the draft");
  assert.equal(state(), "drafted");
  const [made] = JSON.parse(ran(["curate", "hand-in", id]).stdout).orders;
  assert.equal(made.order, `t/${made.slug}`);
  await until(() => orderIn(own, made.slug).state === "blocked" && !waking(made.order, own), "the order to block");

  assert.ok(existsSync(join(own, "orders", made.slug, "wake.log")));
  for (const name of ["curate.log", "runs"]) assert.ok(existsSync(join(own, "requests", id, name)), name);
  assert.ok(!existsSync(join(own, "pi-agent")));
  assert.ok(!existsSync(join(CHURN_STATE_DIR!, "requests", id)));
  if (existsSync(join(CHURN_STATE_DIR!, "churn.sqlite"))) {
    assert.deepEqual(rows(CHURN_STATE_DIR!, "SELECT 1 FROM requests WHERE request_id = ?", id), []);
    assert.equal(orderIn(CHURN_STATE_DIR!, made.slug), undefined);
  }
});

test("an order and a request held by two directories are listed once, as the shared one has them", () => {
  const own = project("t");
  quiet(CHURN_STATE_DIR!, "t", "twice", "/t");
  quiet(own, "t", "twice", "/t");
  const id = seedRequest(CHURN_STATE_DIR!, "twice", "/t");
  mkdirSync(own, { recursive: true });
  const db = openDb(join(own, "churn.sqlite"));
  db.prepare(
    `INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at)
     VALUES (?, '/t', 'twice', 'failed', 1, '2026-01-01', '2026-01-01')`,
  ).run(id);
  db.prepare("UPDATE orders SET state = 'cancelled'").run();
  db.close();

  const [{ orders }, ...others] = JSON.parse(ran(["roster", "--json"]).stdout).repos;
  assert.equal(others.length, 0);
  assert.deepEqual(orders.map((o: any) => [o.order, o.state]), [["t/twice", "open"]]);
  assert.deepEqual(requests().map((request) => [request.request, request.state]), [[id, "asked"]]);
});

test("an unknown request is neither answered nor handed in", () => {
  for (const args of [["answer", "nope", "--text-file", file("answer", "43")], ["hand-in", "nope"]]) {
    const result = churn(["curate", ...args]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "no request nope");
  }
});

const handIn = (slug: string, ...args: string[]) =>
  ran(["order", "--title", slug, "--slug", slug, "--goal-file", file("goal", "The goal.\n"), "--direct", ...args]);
/** The fake model's foreman does nothing by default, which blocks the order. */
const blocked = (dir: string, slug: string) =>
  until(() => orderIn(dir, slug).state === "blocked" && !waking(`t/${slug}`, dir), `${slug} to block`);

test("the first records of a repository go to its project's directory", options, async (t) => {
  await fakeModel(CHURN_STATE_DIR!, HOME!);
  standInCurator(t);
  const own = project("t");

  handIn("first");
  assert.ok(orderIn(own, "first"));
  await blocked(own, "first");

  const { request } = JSON.parse(ran(["curate", "new", "--text-file", file("ask", "Change it.")]).stdout);
  assert.equal(rows(own, "SELECT 1 FROM requests WHERE request_id = ?", request).length, 1);
  await exited([requestRow(request, own)!.runner_pid]);
  assert.equal(existsSync(join(CHURN_STATE_DIR!, "churn.sqlite")), false);

  quiet(CHURN_STATE_DIR!, "s", "elsewhere", "/s");
  handIn("second");
  assert.ok(orderIn(own, "second"));
  assert.equal(orderIn(CHURN_STATE_DIR!, "second"), undefined);
  await blocked(own, "second");
});

const sharedRecords = {
  "a settled order": () => quiet(CHURN_STATE_DIR!, "t", "old", repo),
  "a request": () => seedRequest(CHURN_STATE_DIR!, "old", repo),
};
for (const [name, record] of Object.entries(sharedRecords)) {
  test(`a repository with ${name} in the shared database keeps using it`, options, async () => {
    await fakeModel(CHURN_STATE_DIR!, HOME!);
    record();

    handIn("other");
    assert.ok(orderIn(CHURN_STATE_DIR!, "other"));
    await blocked(CHURN_STATE_DIR!, "other");

    const { event } = JSON.parse(ran(["say", "t/other", "--text-file", file("more", "More.")]).stdout);
    assert.equal(rows(CHURN_STATE_DIR!, "SELECT 1 FROM events WHERE event_id = ?", event).length, 1);
    assert.equal(existsSync(join(project("t"), "churn.sqlite")), false);
    await until(
      () => unsettled(CHURN_STATE_DIR!, "other") === 0 && !waking("t/other", CHURN_STATE_DIR!),
      "the wake of the reply",
    );
  });
}

test("two projects run one slug at once, each with its own queue", options, async () => {
  const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
  const brief = "Do it.\n\nstub:\nwrite fixed yes\nsay Did it.\\nCOMMIT: fix: write fixed marker\\nOUTCOME: done";
  model.scripts.twin = (prompt) =>
    prompt.includes("a new work order")
      ? [["add_task", { role: "implementer", brief }], ["start_attempt", { task: 1 }]]
      : [];

  const other = join(root, "other");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(other, name)), { recursive: true });
    writeFileSync(join(other, name), name === ".factory/factory.yaml" ? text.replace("  id: t\n", "  id: u\n") : text);
  }
  git(other, "init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]]) {
    git(other, "config", key!, value!);
  }
  git(other, "add", ".");
  git(other, "commit", "-q", "-m", "factory");

  const twins = [["t", []], ["u", ["--repo", other]]] as const;
  const terminals: string[] = [];
  writeFileSync(hold, "");
  try {
    for (const [id, args] of twins) {
      handIn("twin", ...args);
      terminals.push(
        await until(
          () => rows(project(id), "SELECT terminal FROM attempts WHERE order_id = ?", `${id}/twin`)[0]?.terminal,
          `the attempt of ${id}/twin`,
        ),
      );
    }

    const [first, second] = await Promise.all(terminals.map((address) => hc.get(address)));
    assert.deepEqual([first?.state, second?.state], ["live", "live"]);
    assert.equal(first!.name, "twin-implementer");
    assert.match(second!.name!,/^twin-[0-9a-f]{6}-implementer$/);
    for (const [id] of twins) {
      assert.equal(orderIn(project(id), "twin", id).slug, "twin");
      assert.deepEqual(rows(project(id), "SELECT * FROM queued_starts"), []);
    }
  } finally {
    rmSync(hold);
  }

  for (const [id] of twins) {
    await until(
      () =>
        rows(project(id), "SELECT state FROM tasks WHERE order_id = ?", `${id}/twin`)[0]?.state === "passed" &&
        unsettled(project(id), "twin", id) === 0 &&
        !waking(`${id}/twin`, project(id)),
      `the task of ${id}/twin to pass`,
    );
  }
});
