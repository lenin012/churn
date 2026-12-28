// A switch of the runtime release and work exclude each other.
import {
  CHURN_CONFIG_DIR, churn, cli, configure, hc, HOME, makeRepo, repo, root, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { statePaths } from "@churn/journal";
import { claimAttempt, createOrder, createRequest, lock, migrations, openDb } from "../../src/db.ts";
import { activities, assertQuiet, leave, noteStart, share, withSwitch } from "../../src/release-guard.ts";
import { runtimeDir } from "../../src/release-state.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { churnTree, pin, select } from "../release-env.ts";

makeRepo(foremanFactory());
configure(`factories:\n  - {path: ${repo}}\n`);

/** A state folder of its own, which this process and its children then use. */
function fresh(name: string, { releases = true } = {}) {
  const top = join(root, name);
  process.env.CHURN_STATE_DIR = top;
  mkdirSync(releases ? join(top, "releases") : top, { recursive: true });
  return top;
}

const paths = (project?: string) => statePaths(process.env, project);
const quiet = (top: string) => withSwitch(top, () => "switched");

function newOrder(project: string | undefined, slug: string) {
  const db = openDb(paths(project).db);
  const { orderId } = createOrder(db, {
    factory: project ?? "s", repo, slug, title: slug, goal: "g", direct: false, definitionHash: "h",
  });
  return { db, orderId };
}

function merge(project: string | undefined, slug: string, doing: "waiting" | "checking", pid = process.pid) {
  const { db, orderId } = newOrder(project, slug);
  db.prepare("INSERT INTO merges (order_id, pid, asked_at, doing, asked_by) VALUES (?, ?, '', ?, 'owner')")
    .run(orderId, pid, doing);
  db.close();
}

test("work in any state directory refuses a switch, naming its project and id", { timeout: TEST_LIMIT_MS }, async () => {
  const top = fresh("work");
  const db = openDb(paths("a").db);
  claimAttempt(db, {
    factory: "a", repo, slug: "x", title: "x", goal: "g", definitionHash: "h", role: "implementer", checks: [],
    minutes: 5, lastRunDir: 0, runDir: (id) => join(root, "run", id),
  });
  db.close();
  merge("b", "m", "checking");
  merge(undefined, "w", "waiting");
  const shared = openDb(paths().db);
  const requestId = createRequest(shared, { repo, text: "t" });
  shared.close();
  const release = lock(join(paths("b").order("awake"), "wake.lock"));
  try {
    const found = activities().map(({ operation, project, id }) => `${operation} ${project} ${id}`);
    for (const expected of [
      "attempt a x/implementer/1", "merge b b/m", "waiting merge s s/w", `curator shared ${requestId}`, "wake b awake",
    ]) {
      assert.ok(found.includes(expected), `${expected} in ${found.join(", ")}`);
    }
    await assert.rejects(quiet(top), /attempt x\/implementer\/1 of project a is active/);
  } finally {
    release();
  }
});

test("a dead merge says that a reconcile settles it", () => {
  fresh("dead");
  merge("a", "d", "checking", spawnSync("true").pid);
  assert.throws(assertQuiet, /merge a\/d of project a is active; .*`churn reconcile` settles it/);
});

test("a started process that has not entered yet refuses a switch", { timeout: TEST_LIMIT_MS }, async () => {
  const top = fresh("starting");
  const child = spawn("sleep", ["60"]);
  noteStart(top, child.pid!, "wake-run", "a");
  await assert.rejects(quiet(top), new RegExp(`wake-run process ${child.pid} of project a`));
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.equal(await quiet(top), "switched");
});

test("a process that began before a switch runs the new release", { timeout: TEST_LIMIT_MS }, async () => {
  const top = fresh("stale");
  await pin(top, "r1", "ONE");
  churnTree(runtimeDir(top, "r2"), "TWO");
  let output = "";
  const exited = await withSwitch(top, async () => {
    const child = spawn(process.execPath, [cli, "--help"], { cwd: repo, env: { ...process.env } });
    child.stdout.on("data", (data) => void (output += data));
    const closed = once(child, "close");
    // Time to reach the guard with the old release still selected.
    await delay(1_000);
    assert.equal(output, "");
    await select(top, "r2");
    // In an object, so that the switch does not wait for it.
    return { closed };
  });
  await exited.closed;
  assert.equal(output.split("\n")[0], "usage: TWO");
});

test("commands share the guard, switches do not, and another state directory is apart", { timeout: TEST_LIMIT_MS }, async () => {
  const other = fresh("apart");
  const top = fresh("shared-guard");
  share(top);
  try {
    const result = churn(["outbox", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    await assert.rejects(quiet(top), /another churn command is running/);
  } finally {
    leave();
  }
  await withSwitch(top, async () => {
    assert.throws(() => share(top, 0), /an update is switching the runtime release/);
    await assert.rejects(quiet(top), /another churn command is running/);
    share(other, 0);
    leave();
    const result = churn(["outbox", "--json"], { CHURN_STATE_DIR: other });
    assert.equal(result.status, 0, result.stderr);
  });
});

test("an idle dashboard, driver or console does not block a switch", { timeout: TEST_LIMIT_MS }, async () => {
  const top = fresh("idle");

  const dashboard = spawn(process.execPath, [cli, "dashboard", "--port", "0"], { cwd: repo, env: { ...process.env } });
  try {
    let url = "";
    dashboard.stdout.on("data", (data) => void (url += data));
    await until(() => url.includes("http://"), "the dashboard");
    assert.equal(await quiet(top), "switched");
  } finally {
    dashboard.kill("SIGKILL");
  }

  const stubs = join(root, "stubs");
  mkdirSync(stubs);
  const stub = (name: string, running: string) => {
    const file = join(stubs, name);
    writeFileSync(file, `#!/bin/sh\ntouch '${running}'\nexec sleep 60\n`);
    chmodSync(file, 0o755);
    return file;
  };

  const driving = join(root, "driving");
  stub("claude", driving);
  const driver = spawn(process.execPath, [cli, "driver", repo], {
    cwd: repo, env: { ...process.env, PATH: `${stubs}${delimiter}${process.env.PATH}` }, stdio: "ignore",
  });
  try {
    await until(() => existsSync(driving), "the driver");
    assert.equal(await quiet(top), "switched");
  } finally {
    driver.kill("SIGKILL");
  }

  const consoled = join(root, "consoled");
  const { address } = await hc.run({
    name: "idle-console",
    cwd: repo,
    labels: {},
    command: { argv: [process.execPath, cli, "console"] },
    env: {
      HOME: HOME!, PATH: process.env.PATH!, CHURN_STATE_DIR: top, CHURN_CONFIG_DIR: CHURN_CONFIG_DIR!,
      HC_SESSION: process.env.HC_SESSION!, CHURN_PI: stub("pi", consoled), TERM: "xterm-256color",
    },
  });
  try {
    await until(() => existsSync(consoled), "the console");
    assert.equal(await quiet(top), "switched");
  } finally {
    await hc.kill(address);
  }
});

test("an older database is read and not migrated, and an unreadable one refuses", () => {
  fresh("schemas");
  const old = paths("old");
  mkdirSync(old.root, { recursive: true });
  const db = new DatabaseSync(old.db);
  db.exec(migrations[0]!);
  db.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL);
    INSERT INTO schema_version VALUES (1);
    INSERT INTO orders VALUES ('old/o', 'old', '/r', 'o', 't', 'g', NULL, 'open', NULL, 'b', 'h', '', '');
    INSERT INTO tasks VALUES ('old/o#1', 'old/o', 1, 'implementer', 'b', 'running', '[]', '', '');
    INSERT INTO attempts VALUES ('o/implementer/1', 'old/o', 'old/o#1', NULL, ${process.pid}, NULL, '/run', NULL, NULL,
      'running', NULL, NULL, NULL, 5, '', NULL);`);
  db.close();
  assert.deepEqual(activities(), [{ operation: "attempt", id: "o/implementer/1", project: "old" }]);
  const read = new DatabaseSync(old.db, { readOnly: true });
  assert.equal(read.prepare("SELECT version FROM schema_version").get()!.version, 1);
  read.close();

  const bad = paths("bad");
  mkdirSync(bad.root, { recursive: true });
  writeFileSync(bad.db, "not a database, and long enough to be taken for no empty file\n".repeat(20));
  assert.throws(assertQuiet, (error: Error) => error.message.includes(`cannot read ${bad.db}`));
});

test("without releases, commands create none", { timeout: TEST_LIMIT_MS }, () => {
  const top = fresh("unpinned", { releases: false });
  for (const args of [["outbox", "--json"], ["reconcile"]]) {
    const result = churn(args);
    assert.equal(result.status, 0, result.stderr);
  }
  noteStart(top, process.pid, "wake-run", "a");
  share(top);
  assert.ok(!existsSync(join(top, "releases")));
});
