import {
  churn, CHURN_STATE_DIR, cli, finished, git, hc, HOME, makeRepo, repo, root, start, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DefinitionRejected, definitionAt } from "../../src/checks.ts";
import {
  addMerge as askedMerge, addPendingLanding, addRuntimeWait, addTask, claimAttempt, claimTask, createOrder, type Db,
  dropPendingLanding, dropRuntimeWait, holdOrder, migrations, nextEvent, openDb, orderById, pendingLandings, queuedCandidates,
  runtimeWait, runtimeWaits, setMerged, setRuntimeWaitLanded, setRuntimeWaitReason,
} from "../../src/db.ts";
import { admittedOrders } from "../../src/detach.ts";
import { askLeadAgain } from "../../src/lead-run.ts";
import { mergeRun } from "../../src/merge.ts";
import { isReleaseSource, readWithOwnLoader, settleRuntimeWait, waitMessage } from "../../src/pending-runtime-update.ts";
import { releasesDir, runtimeDir, schemaOf, writeSelection } from "../../src/release-state.ts";
import { launchAttempt, loadFactory } from "../../src/start.ts";
import { pathsForNew } from "../../src/state.ts";
import { DEFINITION_COMMAND } from "../../src/validate-definition.ts";
import { eligibleStarts } from "../../src/worker-allowance.ts";
import { type Call, fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { interruptPush } from "../git-fault.ts";
import { churnTree, commit, extend, postinstall, select, sourceRepo } from "../release-env.ts";
import { idle, mergeRow } from "../wait-state.ts";

const files = foremanFactory();
// So that the foreman may merge.
files[".factory/factory.yaml"] = files[".factory/factory.yaml"]!.replace("target: main\n", "target: main\n    policy: auto\n");
makeRepo(files);
const model = await fakeModel(CHURN_STATE_DIR!, HOME!);
const paths = pathsForNew(repo, "t");

const limit = { timeout: TEST_LIMIT_MS };
const head = () => git(repo, "rev-parse", "main");

/** An order of the test repository's own records, with one task and its unhandled input event. */
function projectOrder(db: Db, slug: string, of = repo) {
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo: of, slug, title: slug, goal: "g", direct: true, definitionHash: "",
  });
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  return { orderId, eventId };
}

const pause = (db: Db, orderId: string, commit = head()) =>
  addRuntimeWait(db, { repo, orderId, target: "main", commit, reason: "it cannot" });

const claim = (db: Db, orderId: string, eventId: string, workers = 9, of = paths) =>
  claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 2, workers, minutes: { implementer: 5 },
    lastRunDir: () => 0, runDir: of.attempt,
  });

const count = (db: Db, table: string, orderId: string) =>
  Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE order_id = ?`).get(orderId)!.n);

/** Not `churn`, which would block the fake model of this process. */
async function wakeRun(orderId: string): Promise<string> {
  const child = spawn(process.execPath, [cli, "wake-run", orderId], { cwd: repo, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  const [code] = await once(child, "close");
  assert.equal(code, 0, output);
  return output;
}

/** Ends the order and its wait, so that a later test's reconcile finds nothing of it. */
function clear(db: Db, orderId: string) {
  dropRuntimeWait(db, repo, runtimeWait(db, repo)!.commit);
  setMerged(db, orderId, null);
  db.close();
}

test("a waiting project refuses churn start and keeps no order or attempt", limit, () => {
  const db = openDb(paths.db);
  const { orderId } = projectOrder(db, "landing");
  pause(db, orderId);

  const refused = start("implementer", "fresh", "say OUTCOME: done");
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /cannot read commit [0-9a-f]{7}: it cannot; run `churn update`\. No attempt was started\./);
  // A wait recorded after `start` looked is found by the claim.
  assert.throws(() => claimAttempt(db, {
    factory: "t", repo, slug: "fresh", title: "f", goal: "g", definitionHash: "", role: "implementer", checks: [],
    minutes: 5, lastRunDir: 0, runDir: paths.attempt,
  }), /run `churn update`\. No attempt was started\./);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM orders WHERE slug = 'fresh'").get()!.n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM attempts").get()!.n, 0);
  clear(db, orderId);
});

test("a queued start and an unhandled event stay through a wake and a reconcile", limit, async () => {
  const db = openDb(paths.db);
  const { orderId, eventId } = projectOrder(db, "queued");
  // A commit that cannot be read, so that the reconcile keeps the landed wait.
  pause(db, orderId, "0".repeat(40));
  setRuntimeWaitLanded(db, repo, "0".repeat(40));
  const queued = claim(db, orderId, eventId);
  assert.deepEqual(queued, { queued: true, why: waitMessage(runtimeWait(db, repo)!) });
  addPendingLanding(db, { repo, orderId, commit: head(), tip: head(), every: 10 });

  assert.match(await wakeRun(orderId), /run `churn update`/);
  const reconciled = churn(["reconcile"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);

  // A wake that reconcile started would have made its log at once.
  assert.equal(existsSync(join(paths.order("queued"), "wake.log")), false);
  assert.equal(count(db, "queued_starts", orderId), 1);
  assert.equal(count(db, "attempts", orderId), 0);
  assert.equal(orderById(db, orderId).state, "open");
  assert.equal(nextEvent(db, orderId)?.eventId, eventId);
  // The full checks of a waiting repository are left alone too.
  assert.equal(pendingLandings(db, repo).length, 1);
  dropPendingLanding(db, orderId, head());
  clear(db, orderId);
});

test("a wait that begins while the foreman decides queues its start", limit, async () => {
  const db = openDb(paths.db);
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug: "deciding", title: "d", goal: "g", direct: true, definitionHash: "",
  });
  const calls: Call[] = [["add_task", { role: "implementer", brief: "b" }], ["start_attempt", { task: 1 }]];
  model.scripts.deciding = () => {
    pause(db, orderId);
    return calls;
  };

  await wakeRun(orderId);

  assert.equal(orderById(db, orderId).state, "open");
  assert.equal(count(db, "queued_starts", orderId), 1);
  assert.equal(count(db, "attempts", orderId), 0);
  assert.ok(model.bodies.some((body) => body.includes("It starts by itself once that no longer holds.")));
  clear(db, orderId);
});

test("a wait that begins while the foreman decides to merge keeps the merge for later", limit, async () => {
  const db = openDb(paths.db);
  const { orderId, eventId } = projectOrder(db, "choosing");
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(orderId);
  model.scripts.choosing = () => {
    pause(db, orderId);
    return [["merge", {}]];
  };
  const log = join(paths.order("choosing"), "merge.log");

  await wakeRun(orderId);

  assert.ok(model.bodies.some((body) => body.includes("the merge starts when you stop")));
  assert.equal(orderById(db, orderId).state, "open");
  assert.equal(nextEvent(db, orderId)?.eventId, eventId);
  assert.equal(mergeRow(orderId), undefined);
  assert.equal(existsSync(log), false);

  dropRuntimeWait(db, repo, head());
  await wakeRun(orderId);
  // The merge is asked for without asking the foreman again, and this order has nothing to land.
  await until(() => orderById(db, orderId).state === "blocked" && !mergeRow(orderId), "the merge of choosing");
  assert.match(orderById(db, orderId).reason!, /^merge: no worktree/);
  assert.equal(model.prompts.choosing!.length, 1);
  db.close();
});

test("a foreman that fails once the project waits does not block the order", limit, async () => {
  const db = openDb(paths.db);
  const { orderId, eventId } = createOrder(db, {
    factory: "t", repo, slug: "failing", title: "f", goal: "g", direct: true, definitionHash: "",
  });
  model.scripts.failing = () => {
    pause(db, orderId);
    return "fail";
  };

  assert.match(await wakeRun(orderId), /foreman failed/);

  assert.equal(orderById(db, orderId).state, "open");
  assert.equal(nextEvent(db, orderId)?.eventId, eventId);
  clear(db, orderId);
});

test("a wait between the claim and the launch puts the start back in the queue", limit, async () => {
  const db = openDb(paths.db);
  const { orderId, eventId } = projectOrder(db, "launching");
  const claimed = claim(db, orderId, eventId);
  assert.ok("attemptId" in claimed, JSON.stringify(claimed));
  const id = claimed.attemptId;
  const factory = await loadFactory(repo);
  pause(db, orderId);

  const terminal = await launchAttempt({ db, hc, paths, factory }, {
    id, order: "launching", role: "implementer", repo, title: "l", brief: "b", checks: [],
    runDir: paths.attempt(id), startedAt: new Date().toISOString(),
  });

  assert.equal(terminal, null);
  assert.deepEqual(await hc.list({ "churn.attempt": id }, { all: true }), []);
  assert.equal(db.prepare("SELECT result FROM attempts WHERE attempt_id = ?").get(id)!.result, "not_started");
  assert.equal(count(db, "queued_starts", orderId), 1);
  assert.equal(orderById(db, orderId).state, "open");
  clear(db, orderId);
});

test("another repository in the same database still starts", limit, async () => {
  const db = openDb(join(mkdtempSync(join(root, "two-")), "churn.sqlite"));
  const held = projectOrder(db, "held");
  const other = projectOrder(db, "other", "/elsewhere");
  // With no free worker, both are queued.
  claim(db, held.orderId, held.eventId, 0);
  claim(db, other.orderId, other.eventId, 0);
  pause(db, held.orderId);

  assert.equal(queuedCandidates(db).length, 2);
  const orderIds = (orders: { orderId: string }[]) => orders.map(({ orderId }) => orderId);
  assert.deepEqual(orderIds(await eligibleStarts(db, paths)), [other.orderId]);
  assert.deepEqual(orderIds(await admittedOrders(db, [held, other])), [other.orderId]);
  assert.ok("attemptId" in claimAttempt(db, {
    factory: "t", repo: "/elsewhere", slug: "direct", title: "d", goal: "g", definitionHash: "", role: "implementer",
    checks: [], minutes: 5, lastRunDir: 0, runDir: paths.attempt,
  }));
  db.close();
});

test("the lead is not asked again for a waiting project", limit, async () => {
  const db = openDb(join(mkdtempSync(join(root, "lead-")), "churn.sqlite"));
  // A repository whose factory does not load is asked about, so that the run logs why.
  const first = projectOrder(db, "first", "/nowhere");
  projectOrder(db, "second", "/nowhere");
  addRuntimeWait(db, { repo: "/nowhere", orderId: first.orderId, target: "main", commit: "c", reason: "r" });
  const log = join(paths.root, "lead", "lead.log");

  await askLeadAgain(db, paths, "/nowhere");
  assert.equal(existsSync(log), false);
  dropRuntimeWait(db, "/nowhere", "c");
  await askLeadAgain(db, paths, "/nowhere");
  await until(() => existsSync(log), "the run of the lead");
  db.close();
});

/** A commit beside `main`, which `main` does not hold. */
function aside(files: Record<string, string>): string {
  git(repo, "switch", "-q", "-c", `aside-${Object.keys(files).length}-${Date.now()}`);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "aside");
  const commit = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "-q", "main");
  return commit;
}

/** A database with one order and its unconfirmed wait for `commit`. */
function waiting(commit: string): { db: Db; orderId: string } {
  const db = openDb(join(mkdtempSync(join(root, "wait-")), "churn.sqlite"));
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug: "one", title: "one", goal: "g", direct: true, definitionHash: "",
  });
  addRuntimeWait(db, { repo, orderId, target: "main", commit, reason: "it cannot" });
  return { db, orderId };
}

function addMerge(db: Db, orderId: string, pid: number) {
  db.prepare("INSERT INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, ?, 'x', 'checking', 'owner')")
    .run(orderId, pid);
}

test("a rejected definition throws DefinitionRejected, and a missing commit does not", limit, async () => {
  const invalid = aside({ ".factory/factory.yaml": "schemaVersion: nonsense\n" });
  await assert.rejects(definitionAt(repo, invalid), (error: Error) => {
    assert.ok(error instanceof DefinitionRejected);
    assert.match(error.message, /^invalid factory definition at [0-9a-f]{7}: \.factory\/factory\.yaml/);
    return true;
  });
  await assert.rejects(definitionAt(repo, "0".repeat(40)), (error: Error) => !(error instanceof DefinitionRejected));
});

test("a pending row becomes landed when the target holds the commit", limit, async () => {
  const { db } = waiting(head());
  assert.deepEqual(runtimeWaits(db), []);
  assert.equal(runtimeWait(db, repo)!.landedAt, null);

  assert.equal(await settleRuntimeWait(db, repo), "landed");
  assert.deepEqual(runtimeWaits(db), [runtimeWait(db, repo)]);
  assert.ok(runtimeWait(db, repo)!.landedAt);
  assert.equal(await settleRuntimeWait(db, repo), undefined);
  db.close();
});

test("a pending row is dropped when the target does not hold the commit", limit, async () => {
  const { db, orderId } = waiting(aside({ unlanded: "x" }));
  addMerge(db, orderId, spawnSync("true").pid!);
  assert.equal(await settleRuntimeWait(db, repo), "dropped");
  assert.equal(runtimeWait(db, repo), undefined);
  assert.equal(await settleRuntimeWait(db, repo), undefined);
  db.close();
});

test("a pending row stays while its merge lives", limit, async () => {
  const { db, orderId } = waiting(aside({ later: "x" }));
  addMerge(db, orderId, process.ppid);
  assert.equal(await settleRuntimeWait(db, repo), undefined);
  assert.equal(runtimeWait(db, repo)!.landedAt, null);
  db.close();
});

test("a wake that drops a wait wakes the events that it held back", limit, async () => {
  const db = openDb(paths.db);
  const { orderId } = projectOrder(db, "unconfirmed");
  const held = projectOrder(db, "heldback");
  pause(db, orderId, aside({ dropped: "x" }));

  await wakeRun(orderId);

  assert.equal(runtimeWait(db, repo), undefined);
  // Its foreman does nothing, which blocks it.
  await until(() => orderById(db, held.orderId).state === "blocked", "the wake of heldback");
  db.close();
});

test("a merge of the waiting commit confirms the wait, and one of another commit does not", () => {
  const { db, orderId } = waiting("c1");
  setMerged(db, orderId, "c2");
  assert.equal(runtimeWait(db, repo)!.landedAt, null);
  setMerged(db, orderId, "c1");
  assert.ok(runtimeWait(db, repo)!.landedAt);
  db.close();
});

test("a repository has one wait, which only its own commit changes or drops", () => {
  const { db, orderId } = waiting("c1");
  addRuntimeWait(db, { repo, orderId, target: "main", commit: "c2", reason: "newer" });
  setRuntimeWaitReason(db, repo, "c1", "stale");
  assert.equal(runtimeWait(db, repo)!.commit, "c2");
  assert.equal(runtimeWait(db, repo)!.reason, "newer");
  setRuntimeWaitReason(db, repo, "c2", "changed");
  assert.equal(runtimeWait(db, repo)!.reason, "changed");
  assert.equal(dropRuntimeWait(db, repo, "c1"), false);
  assert.equal(dropRuntimeWait(db, repo, "c2"), true);
  assert.equal(runtimeWait(db, repo), undefined);
  db.close();
});

test("the wait's message is one line that names the commit, the reason and the update", () => {
  assert.equal(
    waitMessage({ commit: "0123456789", reason: "first\n  second" }),
    "the selected Churn release cannot read commit 0123456: first second; run `churn update`",
  );
});

test("only the source checkout of the selected release is its source", async () => {
  const top = mkdtempSync(join(root, "top-"));
  assert.equal(isReleaseSource(top, repo), false);
  mkdirSync(releasesDir(top));
  const current = { id: "r", commit: "c", takenAt: "x", schema: [] };
  await writeSelection(top, { version: 1, source: repo, current, previous: null, backup: null });
  const link = join(top, "link");
  symlinkSync(repo, link);
  assert.equal(isReleaseSource(top, link), true);
  assert.equal(isReleaseSource(top, root), false);
});

test("a commit that only its own loader reads is read with it, in a short environment", limit, async () => {
  const candidate = sourceRepo(join(root, "candidate"), foremanFactory(), { ownLoader: true });
  const logs = join(root, "definition-logs");
  const saw = join(root, "definition-install-saw");
  const manifest = JSON.parse(readFileSync(join(candidate, "package.json"), "utf8"));
  const script = `echo "\${CHURN_CONFIG_DIR-unset} \${PLANTED_TOKEN-unset} $HOME" > '${saw}' && ${postinstall(true)}`;
  const newer = extend(candidate, { "package.json": JSON.stringify({ ...manifest, scripts: { postinstall: script } }) });
  await assert.rejects(definitionAt(candidate, newer), DefinitionRejected);

  process.env.PLANTED_TOKEN = "secret";
  let installs = 0;
  try {
    const definition = await readWithOwnLoader(candidate, newer, { logs, onStart: () => void installs++ });
    assert.deepEqual(Object.keys(definition.checks), ["fixed"]);
  } finally {
    delete process.env.PLANTED_TOKEN;
  }
  assert.equal(installs, 1);
  const [config, token, home] = readFileSync(saw, "utf8").trim().split(" ");
  assert.match(config!, /churn-definition-.*\/scratch\/config$/);
  assert.equal(token, "unset");
  assert.match(home!, /churn-definition-.*\/scratch\/home$/);
  assert.equal(existsSync(home!), false);

  const yaml = readFileSync(join(candidate, ".factory/factory.yaml"), "utf8");
  const invalid = commit(candidate, {
    ".factory/factory.yaml": yaml.replace("x-churn:\n", "x-churn:\n  otherKey: true\n"),
  });
  await assert.rejects(readWithOwnLoader(candidate, invalid, { logs }), (error: Error) => {
    assert.ok(error instanceof DefinitionRejected);
    assert.match(error.message, /^invalid factory definition at [0-9a-f]{7}: .*otherKey: unknown key/);
    return true;
  });

  const without = commit(candidate, { "packages/cli/src/main.ts": "process.exit(1);\n" });
  await assert.rejects(readWithOwnLoader(candidate, without, { logs }), (error: Error) => {
    assert.ok(!(error instanceof DefinitionRejected));
    assert.match(error.message, /`definition-info` .* log .*definition-info\.log$/);
    return true;
  });
});

const MISSING = "0".repeat(40);

/** Records a landed wait of `of`. */
function landedWait(db: Db, orderId: string, commit: string, of = repo) {
  addRuntimeWait(db, { repo: of, orderId, target: "main", commit, reason: "it cannot" });
  setRuntimeWaitLanded(db, of, commit);
}

function shownRepos() {
  const { status, stdout, stderr } = churn(["roster", "--json"]);
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout).repos as { repo: string; pendingRuntimeUpdate?: object }[];
}

test("the roster shows a landed wait on its project, also with no order, and on no other", limit, () => {
  const db = openDb(paths.db);
  const { orderId } = projectOrder(db, "shown");
  // A commit that cannot be read, so that the wait stays.
  landedWait(db, orderId, MISSING, "/norows");
  // A wait that no merge has confirmed.
  addRuntimeWait(db, { repo: "/pending", orderId, target: "main", commit: MISSING, reason: "r" });

  const repos = shownRepos();

  const pendingRuntimeUpdate = { commit: MISSING, reason: "it cannot", nextStep: "churn update" };
  assert.deepEqual(repos.find((found) => found.repo === "/norows"),
    { repo: "/norows", name: "norows", running: 0, orders: [], pendingRuntimeUpdate });
  assert.equal("pendingRuntimeUpdate" in repos.find((found) => found.repo === repo)!, false);
  assert.equal(repos.some((found) => found.repo === "/pending"), false);
  dropRuntimeWait(db, "/norows", MISSING);
  dropRuntimeWait(db, "/pending", MISSING);
  setMerged(db, orderId, null);
  db.close();
});

test("a reconcile keeps a wait that it cannot end, and ends one whose commit it reads", limit, async () => {
  const db = openDb(paths.db);
  const queued = projectOrder(db, "resumed");
  const held = projectOrder(db, "kept");
  claim(db, queued.orderId, queued.eventId, 0);
  claim(db, held.orderId, held.eventId, 0);
  holdOrder(db, held.orderId, "ann");
  const reconcile = () => {
    const result = churn(["reconcile"]);
    assert.equal(result.status, 0, result.stderr);
    return result.stderr;
  };

  landedWait(db, queued.orderId, aside({ ".factory/factory.yaml": "schemaVersion: nonsense\n", other: "x" }));
  reconcile();
  assert.match(runtimeWait(db, repo)!.reason, /^invalid factory definition at [0-9a-f]{7}: /);
  assert.equal(count(db, "attempts", queued.orderId), 0);

  landedWait(db, queued.orderId, MISSING);
  assert.match(reconcile(), /runtime wait of /);
  assert.equal(runtimeWait(db, repo)!.reason, "it cannot");

  landedWait(db, queued.orderId, head());
  reconcile();
  assert.equal(runtimeWait(db, repo), undefined);
  await until(() => count(db, "attempts", queued.orderId) === 1, "the queued start");
  assert.equal(count(db, "attempts", held.orderId), 0);
  assert.equal(orderById(db, held.orderId).state, "open");
  setMerged(db, held.orderId, null);
  db.close();
});

// The landing itself. `source` is the source of a selected release that is a copy of this code, and so lacks the key
// that a candidate adds. These come last, because every later `churn` runs that release.
const source = join(root, "source");
const ledger = join(root, "source-ledger");
/** A candidate's loader is installed only once something reads with it, which leaves a line here. */
const loaderRan = join(root, "source-loader-ran");
const moveOnce = join(root, "source-move");
let base: string | undefined;

function sourceFactory() {
  const files = foremanFactory();
  const fixed = `echo "fixed $(git rev-parse HEAD)" >> ${ledger}; if test -e ${moveOnce}; then rm ${moveOnce}; ` +
    `git -C ${source} commit -q --allow-empty -m moved; fi; test -e fixed`;
  // No stage runs `gone`, so that a candidate can remove it alone.
  const gone = { run: `echo "gone $(git rev-parse HEAD)" >> ${ledger}`, required: false };
  const definition = { run: DEFINITION_COMMAND, required: false };
  const checks = `    fixed: ${JSON.stringify({ run: fixed })}\n    gone: ${JSON.stringify(gone)}\n` +
    `    definition: ${JSON.stringify(definition)}\n`;
  const factory = files[".factory/factory.yaml"]!;
  files[".factory/factory.yaml"] = factory.replace(/    fixed: \{ run: .*\}\n/, () => checks);
  assert.notEqual(files[".factory/factory.yaml"], factory);
  return files;
}

/** Selects the old release of the source, whose main and records are as before any landing. */
async function released() {
  if (!base) {
    sourceRepo(source, sourceFactory(), { ownLoader: true });
    base = git(source, "rev-parse", "HEAD");
    churnTree(runtimeDir(CHURN_STATE_DIR!, "old"), "old");
  }
  await select(CHURN_STATE_DIR!, "old", source);
  git(source, "reset", "-q", "--hard", base);
  const db = openDb(paths.db);
  const wait = runtimeWait(db, source);
  if (wait) dropRuntimeWait(db, source, wait.commit);
  db.close();
  rmSync(loaderRan, { force: true });
}

/** Not `churn`, which would block the fake model of this process. */
async function run(args: string[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [cli, ...args], {
    cwd: source, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const [status] = await once(child, "close");
  return { status, stdout, stderr };
}

/** A work order on the source whose branch adds the key, after `change` to its worktree. Returns its head. */
async function candidate(slug: string, change: (tree: string) => void = () => {}, records?: string): Promise<string> {
  const brief = join(root, `${slug}.md`);
  writeFileSync(brief, `# Work on ${slug}\n\nstub:\nwrite fixed yes\nsay Did it.\\nCOMMIT: fix: add the fixed marker\\nOUTCOME: done\n`);
  const started = await run(["start", "implementer", "--brief", brief, "--order", slug]);
  assert.equal(started.status, 0, started.stderr);
  await finished(JSON.parse(started.stdout).terminal);
  // A wake still at work could fill the queue, or hold the lock that an in-process merge would block on.
  await until(() => idle(`t/${slug}`, records), `${slug} to be idle`);

  const tree = `${source}.churn-${slug}`;
  change(tree);
  const manifest = JSON.parse(readFileSync(join(tree, "package.json"), "utf8"));
  const scripts = { postinstall: `echo ran >> '${loaderRan}' && ${postinstall(true)}` };
  return extend(tree, { "package.json": JSON.stringify({ ...manifest, scripts }) });
}

function changeFactory(tree: string, from: string | RegExp, to: string) {
  const path = join(tree, ".factory/factory.yaml");
  const text = readFileSync(path, "utf8");
  assert.notEqual(text.replace(from, to), text);
  writeFileSync(path, text.replace(from, to));
}

const ended = (slug: string) => until(() => !mergeRow(`t/${slug}`), `the merge of ${slug}`);
const sourceMain = () => git(source, "rev-parse", "main");
const mergeLog = (slug: string) => readFileSync(join(paths.order(slug), "merge.log"), "utf8");
const ledgerLines = () => readFileSync(ledger, "utf8").trimEnd().split("\n").sort();

async function ownerMerges(slug: string) {
  rmSync(ledger, { force: true });
  const result = await run(["merge", `t/${slug}`]);
  assert.equal(result.status, 0, result.stderr);
  await ended(slug);
  return result;
}

async function mergeInProcess(slug: string, by: "owner" | "foreman") {
  const db = openDb(paths.db);
  assert.equal(askedMerge(db, `t/${slug}`, by, () => process.pid), undefined);
  db.close();
  await mergeRun(`t/${slug}`, by);
  // A blocked merge sets it, which would fail this file.
  process.exitCode = 0;
}

test("the foreman hands a landing that only its own loader reads to the owner", limit, async () => {
  await released();
  await candidate("handed", (tree) => changeFactory(tree, /    gone: .*\n/, ""));

  await mergeInProcess("handed", "foreman");

  const db = openDb(paths.db);
  const order = orderById(db, "t/handed");
  assert.equal(order.state, "blocked");
  assert.match(order.reason!, /cannot read the definition at [0-9a-f]{7}; only the owner merges it$/);
  assert.equal(runtimeWait(db, source), undefined);
  assert.equal(sourceMain(), base);
  assert.equal(existsSync(loaderRan), false);
  db.close();
});

test("the owner's merge proves the commit with its own checks, lands it and pauses the project", limit, async () => {
  await candidate("behind");
  const db = openDb(paths.db);
  const later = projectOrder(db, "later", source);
  claim(db, later.orderId, later.eventId, 0);
  const head = git(source, "rev-parse", "churn/handed");

  const merged = await ownerMerges("handed");

  assert.deepEqual(JSON.parse(merged.stdout), { order: "t/handed", slug: "handed" });
  assert.match(merged.stderr, /run `churn update`/);
  assert.equal(sourceMain(), head);
  // `gone` is removed by the commit, and runs as the target declares it.
  assert.deepEqual(ledgerLines(), [`fixed ${head}`, `gone ${head}`]);
  // The old release refuses the new key, so the definition check passes on what the commit's own loader read.
  const short = head.slice(0, 7);
  assert.match(readFileSync(join(paths.order("handed"), "merge", short, "definition.log"), "utf8"),
    new RegExp(`^the loader of commit ${short} itself read the definition \\(ADR 0106\\): [\\s\\S]*newKey`));
  assert.deepEqual(
    db.prepare("SELECT passed, commit_sha FROM proofs WHERE order_id = 't/handed' AND name = 'definition'").all()
      .map((row) => ({ ...row })),
    [{ passed: 1, commit_sha: head }],
  );
  assert.equal(orderById(db, "t/handed").state, "merged", mergeLog("handed"));
  assert.equal(runtimeWait(db, source)!.commit, head);
  assert.ok(runtimeWait(db, source)!.landedAt);
  assert.match(mergeLog("handed"), new RegExp(`main is at ${head}, .*run \`churn update\``));

  const reconciled = await run(["reconcile"]);
  assert.equal(reconciled.status, 0, reconciled.stderr);
  assert.equal(count(db, "queued_starts", later.orderId), 1);
  assert.equal(count(db, "attempts", later.orderId), 0);
  assert.equal(orderById(db, later.orderId).state, "open");
  assert.equal(nextEvent(db, later.orderId)?.eventId, later.eventId);

  const refused = await run(["merge", "t/behind"]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /run `churn update`/);
  // A merge that was in line when the wait began.
  await mergeInProcess("behind", "owner");
  assert.equal(orderById(db, "t/behind").state, "blocked");
  assert.match(orderById(db, "t/behind").reason!, /run `churn update`/);
  assert.equal(mergeRow("t/behind"), undefined);
  setMerged(db, later.orderId, null);
  db.close();
});

test("a landing that is rejected or fails its check leaves no wait", limit, async () => {
  const refused = async (slug: string, reason: RegExp) => {
    await ownerMerges(slug);
    const db = openDb(paths.db);
    assert.equal(orderById(db, `t/${slug}`).state, "blocked", mergeLog(slug));
    assert.match(orderById(db, `t/${slug}`).reason!, reason);
    assert.equal(runtimeWait(db, source), undefined);
    assert.equal(sourceMain(), base);
    db.close();
  };

  await released();
  await candidate("rejected", (tree) => changeFactory(tree, "x-churn:\n", "x-churn:\n  otherKey: true\n"));
  await refused("rejected", /invalid factory definition at [0-9a-f]{7}: .*otherKey/);

  // Its own loader cannot know the default branch, and accepts it.
  await released();
  await candidate("retargeted", (tree) => changeFactory(tree, "target: main\n", "target: other\n"));
  await refused("retargeted", /invalid factory definition at [0-9a-f]{7}: .*"other", not the default branch "main"/);
  assert.equal(existsSync(loaderRan), true);

  await released();
  await candidate("unfixed", (tree) => git(tree, "rm", "-q", "fixed"));
  await refused("unfixed", /fixed failed on [0-9a-f]{7}/);

  await released();
  await candidate("elsewhere");
  await select(CHURN_STATE_DIR!, "old", repo);
  await refused("elsewhere", /invalid factory definition at [0-9a-f]{7}: .*newKey/);
  assert.equal(existsSync(loaderRan), false);
});

/** Interrupts the push of a new candidate, and returns its head. `meanwhile` runs once the merge is asked. */
async function interrupted(
  slug: string,
  moment: "before" | "after",
  { victim, meanwhile }: { victim?: "merge" | "wt"; meanwhile?: () => Promise<void> } = {},
) {
  await released();
  const head = await candidate(slug);
  let client: ReturnType<typeof run> | undefined;
  await interruptPush(slug, {
    moment, victim, of: source,
    // This `churn merge` stays until the merge ends.
    ask: async (id, env) => {
      client = run(["merge", id], env);
      await until(() => mergeRow(id), `the merge row of ${id}`);
      await meanwhile?.();
    },
  });
  assert.equal((await client!).status, 0);
  return head;
}

test("a merge whose push dies settles its own wait by what the target holds", limit, async () => {
  const db = openDb(paths.db);
  /** Asks for a start while the push is held, which the recorded wait refuses. */
  const refusedStart = (slug: string) => {
    const order = projectOrder(db, slug, source);
    const meanwhile = async () => {
      const wait = await until(() => runtimeWait(db, source), "the wait");
      assert.equal(wait.landedAt, null);
      assert.deepEqual(claim(db, order.orderId, order.eventId), { queued: true, why: waitMessage(wait) });
    };
    return { orderId: order.orderId, meanwhile };
  };

  const stays = refusedStart("stays");
  const landed = await interrupted("push-landed", "after", { victim: "wt", meanwhile: stays.meanwhile });
  await ended("push-landed");
  assert.equal(orderById(db, "t/push-landed").state, "blocked", mergeLog("push-landed"));
  assert.equal(sourceMain(), landed);
  assert.equal(runtimeWait(db, source)!.commit, landed);
  assert.ok(runtimeWait(db, source)!.landedAt);
  assert.equal(count(db, "queued_starts", stays.orderId), 1);
  assert.equal(count(db, "attempts", stays.orderId), 0);
  // Asked again, it only finishes what has landed.
  assert.equal((await run(["merge", "t/push-landed"])).status, 0);
  await ended("push-landed");
  assert.equal(orderById(db, "t/push-landed").state, "merged", mergeLog("push-landed"));
  setMerged(db, stays.orderId, null);

  const goesOn = refusedStart("goes-on");
  await interrupted("push-lost", "before", { victim: "wt", meanwhile: goesOn.meanwhile });
  await ended("push-lost");
  assert.equal(orderById(db, "t/push-lost").state, "blocked", mergeLog("push-lost"));
  assert.equal(sourceMain(), base);
  assert.equal(runtimeWait(db, source), undefined);
  await until(() => count(db, "attempts", goesOn.orderId) === 1, "the refused start");
  db.close();
});

test("a merge killed at its push keeps the wait only if the target holds the commit", limit, async () => {
  const pushed = await interrupted("pushed", "after");
  const db = openDb(paths.db);
  assert.equal(runtimeWait(db, source)!.landedAt, null);
  assert.equal((await run(["reconcile"])).status, 0);
  await until(() => orderById(db, "t/pushed").state === "merged", "the restarted merge");
  await ended("pushed");
  assert.equal(runtimeWait(db, source)!.commit, pushed);
  assert.ok(runtimeWait(db, source)!.landedAt);

  await interrupted("unpushed", "before");
  assert.equal(runtimeWait(db, source)!.landedAt, null);
  // The dead merge's row would make `churn update` refuse.
  const again = await run(["merge", "t/unpushed"]);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /run `churn reconcile`/);
  // As if the merge started in its place had died too, so the order is given up.
  db.prepare("UPDATE merges SET restarted = 1 WHERE order_id = 't/unpushed'").run();
  assert.equal((await run(["reconcile"])).status, 0);
  assert.equal(orderById(db, "t/unpushed").state, "blocked");
  assert.equal(runtimeWait(db, source), undefined);
  db.close();
});

test("a target that moves during the checks is read and proved again", limit, async () => {
  await released();
  await candidate("moving");
  writeFileSync(moveOnce, "");

  await ownerMerges("moving");

  const db = openDb(paths.db);
  assert.equal(orderById(db, "t/moving").state, "merged", mergeLog("moving"));
  assert.equal(runtimeWait(db, source)!.commit, sourceMain());
  assert.equal(ledgerLines().filter((line) => line.startsWith("fixed ")).length, 2);
  assert.equal(readFileSync(loaderRan, "utf8"), "ran\nran\n");
  db.close();
});

test("a compatible churn update ends the wait and starts the waiting task", limit, async () => {
  // Sets the source up, and its main back.
  await released();
  // An installation of its own, because `update` refuses while the records of the other tests show work.
  const state = join(root, "state-update");
  process.env.CHURN_STATE_DIR = state;
  try {
    await fakeModel(state, HOME!);
    churnTree(runtimeDir(state, "old"), "old");
    await select(state, "old", source, schemaOf(migrations));
    // Its checks pass, and the worker's `fixed` still changes it.
    const before = commit(source, { fixed: "before\n" });
    // A commit beside main whose check fails.
    git(source, "switch", "-q", "-c", "failing");
    git(source, "rm", "-q", "fixed");
    git(source, "commit", "-q", "-m", "failing");
    git(source, "switch", "-q", "main");

    const records = join(state, "projects", "t");
    await candidate("updated", undefined, records);
    const local = pathsForNew(source, "t");
    const db = openDb(local.db);
    const waiting = projectOrder(db, "waiting", source);
    claim(db, waiting.orderId, waiting.eventId, 0, local);
    setMerged(db, projectOrder(db, "unrelated").orderId, null);

    const merged = await run(["merge", "t/updated"]);
    assert.equal(merged.status, 0, merged.stderr);
    await until(() => !mergeRow("t/updated", records), "the merge of updated");
    const landed = sourceMain();
    assert.equal(runtimeWait(db, source)?.commit, landed);

    const update = async (args: string[] = []) => {
      const result = await run(["update", ...args]);
      return { ...result, waits: runtimeWait(db, source) !== undefined };
    };
    const shown = async () => {
      const result = await run(["roster", "--json"]);
      assert.equal(result.status, 0, result.stderr);
      const repos = JSON.parse(result.stdout).repos as { repo: string; pendingRuntimeUpdate?: object }[];
      assert.equal("pendingRuntimeUpdate" in repos.find((found) => found.repo === repo)!, false);
      return repos.find((found) => found.repo === source)!.pendingRuntimeUpdate;
    };
    const reason = runtimeWait(db, source)!.reason;
    assert.match(reason, /invalid factory definition at /);
    assert.deepEqual(await shown(), { commit: landed, reason, nextStep: "churn update" });
    assert.equal(count(db, "queued_starts", waiting.orderId), 1);
    assert.equal(count(db, "attempts", waiting.orderId), 0);
    assert.equal(orderById(db, waiting.orderId).state, "open");

    const failed = await update(["--commit", "failing"]);
    assert.equal(failed.status, 1, failed.stdout);
    assert.match(failed.stderr, /check fixed failed[\s\S]*runtime release is unchanged/);
    assert.equal(failed.waits, true);

    const earlier = await update(["--commit", before]);
    assert.equal(earlier.status, 0, earlier.stderr);
    assert.match(earlier.stdout, new RegExp(`took ${before}[\\s\\S]*still waits: .*newKey`));
    assert.equal(earlier.waits, true);
    assert.equal(count(db, "attempts", waiting.orderId), 0);

    const compatible = await update(["--commit", landed]);
    assert.equal(compatible.status, 0, compatible.stderr);
    assert.match(compatible.stdout, new RegExp(`took ${landed}[\\s\\S]*no longer waits`));
    assert.equal(compatible.waits, false);
    await until(() => count(db, "attempts", waiting.orderId) === 1, "the waiting task to start");
    assert.equal(await shown(), undefined);

    // As if an update had switched and then died before the handoff.
    addRuntimeWait(db, { repo: source, orderId: waiting.orderId, target: "main", commit: landed, reason: "r" });
    setRuntimeWaitLanded(db, source, landed);
    const again = await update(["--commit", landed]);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, new RegExp(`already on ${landed}[\\s\\S]*no longer waits`));
    assert.equal(again.waits, false);
    db.close();
  } finally {
    process.env.CHURN_STATE_DIR = CHURN_STATE_DIR;
  }
});
