// The roster and the dashboard show the last full pass and since when the full checks fail (ADR 0085). They only read.
import { configure, git, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, worker } from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findProjects, readFloor } from "../../src/dashboard-data.ts";
import { claimRun, type Db, fullCheckRecords, openDb, optInFullChecks } from "../../src/db.ts";
import { finishRun, fullCheckStatus } from "../../src/periodic-full-checks.ts";
import { rosterOf } from "../../src/roster.ts";
import { readDbs } from "../../src/state.ts";
import { show } from "../dashboard-dom.ts";
import { foremanWorker } from "../foreman-factory.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";

const limit = { timeout: TEST_LIMIT_MS };
const factoryFile = ".factory/factory.yaml";

const factory = (enabled: boolean) => `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-churn:
  id: t
  account: personal
  merge:
    target: main
  limits:
    attempts: 2
  layeredChecks: { enabled: ${enabled} }
  checks:
    typecheck: { run: "true", level: station }
    integration: { run: "true", level: full }
  lanes:
${integrationLane()}blueprint:
  worker: foreman
  start:
    to: work
  stages:
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [typecheck, integration] }
      to: end
`;

makeRepo({
  [factoryFile]: factory(false),
  ".factory/workers/foreman/worker.md": foremanWorker,
  ".factory/workers/implementer/worker.md": worker("implement"),
  ".factory/workers/reviewer/worker.md": worker("review"),
  ...integrationWorker,
});
configure(`factories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);

function turn(enabled: boolean) {
  writeFileSync(join(repo, factoryFile), factory(enabled));
  git(repo, "commit", "-qam", `layered checks ${enabled}`);
}

function commit(): string {
  git(repo, "commit", "-q", "--allow-empty", "-m", "next");
  return git(repo, "rev-parse", "HEAD");
}

const database = join(PROJECT_STATE_DIR, "churn.sqlite");

function withDb<T>(use: (db: Db) => T): T {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(database);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

function finished(sha: string, state: "passed" | "failed") {
  withDb((db) => {
    const runId = claimRun(db, { repo, source: "manual", commit: sha, start: () => process.pid });
    const failures = state === "failed" ? [{ name: "integration", timedOut: false, excerpt: "" }] : [];
    finishRun(db, runId, { state, reason: null, failures, target: "refs/heads/main" });
  });
}

async function status() {
  const records = readDbs(fullCheckRecords).found.flat();
  return fullCheckStatus((await findProjects()).projects, records);
}

test("a project with the switch off has no entry, and the roster no field", limit, async () => {
  assert.deepEqual(await status(), []);
  assert.deepEqual(await rosterOf([], root, await status()), { repos: [] });
});

test("an entry follows the runs, by the order of the commits", limit, async () => {
  turn(true);
  const [none] = await status();
  assert.deepEqual(none, { repo: none!.repo, lastPass: null, failingSince: null, range: null });

  const base = git(repo, "rev-parse", "HEAD");
  withDb((db) => optInFullChecks(db, repo, base, 10));
  const bad = commit();
  finished(bad, "failed");
  const [failing] = await status();
  assert.deepEqual(Object.keys(failing!), ["repo", "lastPass", "failingSince", "range"]);
  assert.equal(failing!.lastPass, null);
  assert.equal(failing!.failingSince!.commit, bad);
  assert.deepEqual(failing!.range, { from: base, to: bad });

  const good = commit();
  finished(good, "passed");
  const [passing] = await status();
  assert.equal(passing!.lastPass!.commit, good);
  assert.deepEqual([passing!.failingSince, passing!.range], [null, null]);

  finished(bad, "failed");
  assert.deepEqual(await status(), [passing]);
});

test("the roster leaves out the range and keeps its repositories", limit, async () => {
  const [entry] = await status();
  const roster = await rosterOf([], root, [entry!]);
  assert.deepEqual(roster.repos, (await rosterOf([], root)).repos);
  assert.deepEqual(roster.fullChecks, [{ repo: entry!.repo, lastPass: entry!.lastPass, failingSince: null }]);
});

test("the page draws the commits and the range, and reading changes nothing", limit, async () => {
  const bad = commit();
  finished(bad, "failed");
  const state = () => [database, join(repo, ".git/config")].map((file) => readFileSync(file).toString("base64"));
  // The allowance cards load the factory with `wt`, which stores the default branch in the git config the first time.
  await readFloor();
  const before = state();
  const snapshot = await readFloor();
  assert.deepEqual(state(), before);
  assert.deepEqual(snapshot.fullChecks, await status());
  const [entry] = snapshot.fullChecks;

  const section = async (shown: object) => {
    const { floor } = await show(shown, Date.now());
    return floor.tags("section").find((node) => node.tags("h2")[0]!.textContent === "Full checks");
  };
  const drawn = (await section(snapshot))!;
  assert.deepEqual(drawn.tags("dt").map((node) => node.textContent), ["Last pass", "Failing since"]);
  assert.deepEqual(drawn.tags("code").map((node) => node.textContent),
    [entry!.lastPass!.commit.slice(0, 7), bad.slice(0, 7), `${entry!.range!.from}..${bad}`]);
  const { fullChecks: _, ...older } = snapshot;
  assert.equal(await section(older), undefined);
});

test("the mod's lines name both labels", limit, async () => {
  const module = new URL("../../../../herdr-app/mods/churn-roster/full-checks.js", import.meta.url);
  const { fullCheckLines } = await import(module.href);
  assert.deepEqual(fullCheckLines({ lastPass: null, failingSince: null }),
    ["Last pass: none yet", "Failing since: not failing"]);
  const [pass] = fullCheckLines({ lastPass: { commit: "a".repeat(40), at: "2026-01-02T12:00:00Z" }, failingSince: null });
  assert.match(pass, /^Last pass: a{7}, 1\/\d+ \d\d:\d\d$/);
});
