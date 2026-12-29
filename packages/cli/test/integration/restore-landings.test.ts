// `churn restore-landings` on a repository whose commit times the test sets.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { addPiRun, createOrder, type Db, openDb, timingRecords } from "../../src/db.ts";
import { reportOf, reportText } from "../../src/report.ts";

const cli = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-restore-landings-")));
after(() => rmSync(root, { recursive: true, force: true }));

const created = "2025-01-01T00:00:00.000Z";

/** A project with its own state directory, a repository and one database. */
function fixture(name: string, branch = "main") {
  const home = join(root, name);
  const repo = join(home, "repo");
  mkdirSync(repo, { recursive: true });
  const env = {
    PATH: process.env.PATH!,
    HOME: home,
    CHURN_STATE_DIR: join(home, "state"),
    CHURN_CONFIG_DIR: join(home, "config"),
    HC_SESSION: "churn-restore-landings-test",
  };
  const git = (args: string[], extra: Record<string, string> = {}) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c",
      "commit.gpgsign=false", ...args], { encoding: "utf8", env: { ...env, ...extra } }).trim();
  git(["init", "-q", "-b", branch]);
  /** A commit written on the first day and committed on the given one, both two hours east of UTC. */
  const commit = (day: number) => {
    git(["commit", "-q", "--allow-empty", "-m", `day ${day}`], {
      GIT_AUTHOR_DATE: "2026-01-01T12:00:00+02:00",
      GIT_COMMITTER_DATE: `2026-01-0${day}T12:30:45+02:00`,
    });
    return git(["rev-parse", "HEAD"]);
  };
  const database = join(env.CHURN_STATE_DIR, "projects/t/churn.sqlite");
  const db = openDb(database);
  const run = (extra: Record<string, string> = {}, args: string[] = []) =>
    spawnSync(process.execPath, [cli, "restore-landings", ...args], { cwd: repo, env: { ...env, ...extra }, encoding: "utf8" });
  const restored = () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { repo, env, git, commit, database, db, run, restored };
}

/** A merged order that has no observed merge, unless `f` says otherwise. */
function order(db: Db, repo: string, slug: string, commit: string, f: { state?: string; homePatch?: boolean; at?: string } = {}) {
  createOrder(db, {
    factory: "t", repo, slug, title: slug, goal: "g", direct: false, definitionHash: "",
    homePatch: f.homePatch, homeCommit: f.homePatch ? "home" : null,
  });
  const state = f.state ?? "merged";
  db.prepare("UPDATE orders SET created_at = ?, updated_at = ?, state = ?, merged_commit = ? WHERE order_id = ?")
    .run(created, created, state, state === "merged" ? commit : null, `t/${slug}`);
  if (f.at) {
    db.prepare("INSERT INTO outbox (name, data, at) VALUES ('order.merged', ?, ?)")
      .run(JSON.stringify({ id: `t/${slug}` }), f.at);
  }
}

/** A feature whose last order lands it. */
function feature(db: Db, repo: string, id: string, slugs: string[]) {
  db.prepare(
    "INSERT INTO requests (request_id, repo, text, state, runner_pid, created_at, updated_at) VALUES (?, ?, 't', 'handed_in', 1, ?, ?)",
  ).run(id, repo, created, created);
  db.prepare(
    `INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id)
     VALUES (?, ?, 'f', ?, '{}', ?, ?)`,
  ).run(id, repo, `churn-feature/${id}`, created, `t/${slugs.at(-1)}`);
  for (const slug of slugs.slice(0, -1)) {
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, ?)").run(`t/${slug}`, id, slug);
  }
}

const rows = (db: Db, sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
const times = (db: Db) =>
  rows(db, "SELECT order_id, commit_sha, target, committed_at FROM restored_landings ORDER BY order_id");

test("the committer time of each unobserved default landing is stored once, and nothing else changes", () => {
  const { repo, git, commit, db, run, restored } = fixture("restore");
  const first = commit(2);
  const second = commit(3);
  git(["checkout", "-q", "-b", "side"]);
  const aside = commit(4);
  git(["checkout", "-q", "main"]);
  order(db, repo, "solo", first);
  order(db, repo, "slice", first);
  order(db, repo, "land", second);
  feature(db, repo, "sliced", ["slice", "land"]);
  order(db, repo, "gone", "0".repeat(40));
  order(db, repo, "aside", aside);
  order(db, repo, "observed", first, { at: "2026-02-01T00:00:00.000Z" });
  order(db, repo, "patch", first, { homePatch: true });
  order(db, repo, "waiting-slice", first);
  order(db, repo, "waiting-land", first, { state: "open" });
  feature(db, repo, "waiting", ["waiting-slice", "waiting-land"]);
  order(db, "/elsewhere", "foreign", first);
  const kept = () => [
    rows(db, "SELECT * FROM orders ORDER BY order_id"), rows(db, "SELECT * FROM outbox ORDER BY seq"),
    rows(db, "SELECT * FROM default_landings"), rows(db, "SELECT * FROM merges"), rows(db, "SELECT * FROM full_check_runs"),
  ];
  const before = kept();

  assert.deepEqual(restored(), { repo, restoredLandingTimes: 2 });
  assert.deepEqual(times(db), [
    { order_id: "t/land", commit_sha: second, target: "main", committed_at: "2026-01-03T10:30:45.000Z" },
    { order_id: "t/solo", commit_sha: first, target: "main", committed_at: "2026-01-02T10:30:45.000Z" },
  ]);
  assert.deepEqual(kept(), before);
  // The report reads the restored time beside the observed one, which stays apart.
  const solo = timingRecords(db).orders.find((found) => found.orderId === "t/solo")!;
  assert.deepEqual([solo.mergedAt, solo.restoredLandedAt], [null, "2026-01-02T10:30:45.000Z"]);

  const written = rows(db, "SELECT * FROM restored_landings ORDER BY order_id");
  assert.deepEqual(restored(), { repo, restoredLandingTimes: 0 });
  assert.deepEqual(rows(db, "SELECT * FROM restored_landings ORDER BY order_id"), written);
  assert.match(run({}, ["extra"]).stderr, /usage:/);
  db.close();
});

test("the report dates a landing by its restored time, and says how many it dated so", () => {
  const { repo, env, commit, db, restored } = fixture("report");
  // `reportOf` is called in this process.
  Object.assign(process.env, env);
  const day = (n: number) => Date.parse(`2026-01-0${n}T00:00:00.000Z`);
  const iso = (n: number) => new Date(day(n)).toISOString();
  /** A merged order that last changed on the fourth day, with one run of $10 that ended on the given day. */
  const landed = (slug: string, sha: string, ran: number, at?: string) => {
    order(db, repo, slug, sha, { at });
    db.prepare("UPDATE orders SET updated_at = ? WHERE order_id = ?").run(iso(4), `t/${slug}`);
    addPiRun(db, {
      runId: slug, kind: "foreman", orderId: `t/${slug}`, model: "claude-sonnet-5-6",
      tokens: { input: 0, cacheRead: 0, cacheCreation: 0, output: 1_000_000 }, startedAt: iso(ran), endedAt: iso(ran),
    });
  };
  const sha = commit(2);
  landed("unobserved", sha, 2);
  landed("observed", sha, 5, iso(5));
  const usage = (from: number, to: number) => reportOf(repo, day(from), day(to), undefined, true);
  const figures = ({ ordersLanded, restoredLandingTimes, listPriceUsdPerLanding }: ReturnType<typeof usage>["usage"]["window"]) =>
    [ordersLanded, restoredLandingTimes, listPriceUsdPerLanding];

  const before = usage(1, 7).usage;
  assert.deepEqual(figures(before.window), [null, 0, null]);
  assert.equal(before.settledOrders.undatedGroups, 1);

  assert.equal(restored().restoredLandingTimes, 1);
  const both = usage(1, 7);
  assert.deepEqual(figures(both.usage.window), [2, 1, 10]);
  assert.equal(both.usage.settledOrders.undatedGroups, 0);
  const later = usage(4, 7);
  assert.deepEqual(figures(later.usage.window), [1, 0, 10]);
  assert.deepEqual(figures(later.previous!.usage.window), [1, 1, 10]);
  assert.match(reportText(later), /^Previous window\n(  .*\n)+?    restoredLandingTimes: 1$/m);
  assert.deepEqual(figures(usage(7, 9).usage.window), [0, 0, null]);

  // One landing whose commit is gone stays undated; the restored one is still counted.
  landed("gone", "0".repeat(40), 3);
  assert.equal(restored().restoredLandingTimes, 0);
  const unresolved = usage(1, 7);
  assert.deepEqual(figures(unresolved.usage.window), [null, 1, null]);
  assert.equal(unresolved.usage.settledOrders.undatedGroups, 1);
  assert.equal(unresolved.overall.output.landed, null);
  db.close();
});

test("an order that a killed move left in two databases counts once", () => {
  const { repo, commit, database, db, restored } = fixture("copied");
  order(db, repo, "solo", commit(2));
  db.close();
  const copy = join(dirname(dirname(database)), "copy/churn.sqlite");
  mkdirSync(dirname(copy));
  copyFileSync(database, copy);
  assert.deepEqual(restored(), { repo, restoredLandingTimes: 1 });
  for (const path of [database, copy]) {
    const found = openDb(path);
    assert.equal(times(found).length, 1, path);
    found.close();
  }
});

test("a worker is refused, and so is a project whose default branch is not known", () => {
  const worker = fixture("worker");
  order(worker.db, worker.repo, "solo", worker.commit(2));
  worker.db.close();
  const unknown = fixture("unknown", "one");
  order(unknown.db, unknown.repo, "solo", unknown.commit(2));
  unknown.git(["branch", "two"]);
  unknown.db.close();
  for (const [of, extra, message] of [
    [worker, { CHURN_WORKER: "1" }, /a worker may run no churn command/],
    [unknown, {}, /default branch of .* is not known/],
  ] as const) {
    const before = readFileSync(of.database);
    const result = of.run(extra);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(readFileSync(of.database), before);
  }
});
