// The declared checks of `churn update` and a periodic full run of one project take turns (ADR 0109).
import { churn, cli, PROJECT_STATE_DIR, repo, root, CHURN_STATE_DIR, TEST_LIMIT_MS, until } from "../env.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { addPendingLanding, setLandingLanded } from "../../src/db.ts";
import { waitingRun } from "../../src/release-check-turn.ts";
import { mainOf, readSelection } from "../../src/release-state.ts";
import { commitOnMain, mainHead, rows, withDb } from "../feature-landing-env.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";
import { sourceRepo } from "../release-env.ts";

const limit = { timeout: TEST_LIMIT_MS };
const ledger = join(root, "turn-ledger");
/** A check of the suite waits while this file exists. */
const gate = (suite: string) => join(root, `gate-${suite}`);
/** A check of the suite ignores TERM while this file exists. */
const stubborn = (suite: string) => join(root, `stubborn-${suite}`);

// Both checks of both suites run this. It notes `overlap` if the last check of the other suite still runs.
const script = join(root, "suite.sh");
writeFileSync(script, `case "$(pwd)" in */copy) suite=periodic;; */releases/*/runtime) suite=update;; *) suite=merge;; esac
last=$(cat ${root}/last 2>/dev/null)
if test -n "$last" && test "\${last% *}" != "$suite" && kill -0 "\${last#* }" 2>/dev/null; then echo overlap >> ${ledger}; fi
echo "$suite $$" > ${root}/last
test ! -e ${root}/stubborn-$suite || trap '' TERM
echo "start $suite $CHECK $(git rev-parse HEAD)" >> ${ledger}
while test -e ${root}/gate-$suite; do sleep 0.1; done
echo "end $suite $CHECK $(git rev-parse HEAD)" >> ${ledger}
test ! -e ${root}/fail-$suite
`);

const check = (name: string, level: string) => `    ${name}: { run: 'CHECK=${name}; . ${script}', level: ${level} }\n`;
const factory = `schemaVersion: "0.2.0"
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
  layeredChecks: { enabled: true, fullEveryMerges: 2 }
  checks:
${check("typecheck", "station")}${check("integration", "full")}  lanes:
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

sourceRepo(repo, { ".factory/factory.yaml": factory, ...integrationWorker });
// For the source's own code, which makes the first update.
symlinkSync(fileURLToPath(new URL("../../../../node_modules", import.meta.url)), join(repo, "node_modules"));
const made = spawnSync(process.execPath, [mainOf(repo), "update"], { cwd: repo, encoding: "utf8" });
assert.equal(made.status, 0, made.stderr);

const lines = () => (existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n") : []);
const started = (suite: string) => lines().filter((line) => line.startsWith(`start ${suite} `));
const taken = () => readSelection(CHURN_STATE_DIR!)!.current.commit;
const runLog = () => {
  const path = join(PROJECT_STATE_DIR, "full-checks", "run.log");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};
const newestRun = () => rows("SELECT state, pid, restarted FROM full_check_runs ORDER BY rowid DESC LIMIT 1")[0]!;

/** A new commit of main, an empty ledger, and no gate. */
function fresh(name: string) {
  for (const suite of ["update", "periodic"]) {
    rmSync(gate(suite), { force: true });
    rmSync(stubborn(suite), { force: true });
  }
  rmSync(ledger, { force: true });
  rmSync(join(root, "last"), { force: true });
  return commitOnMain(name);
}

/** Makes a periodic run due for the tip of main, and starts it. */
function startPeriodic(name: string) {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const tip = mainHead();
  withDb((db) => {
    for (const orderId of [`t/${name}-one`, `t/${name}-two`]) {
      addPendingLanding(db, { repo, orderId, commit: tip, tip, every: 2 });
      setLandingLanded(db, orderId, tip);
    }
  });
  const result = churn(["reconcile"]);
  assert.equal(result.status, 0, result.stderr);
}

async function passed(restarted = 0) {
  await until(() => newestRun().state !== "running", "the periodic run to end");
  assert.deepEqual([newestRun().state, Number(newestRun().restarted)], ["passed", restarted], runLog());
}

function update() {
  const child = spawn(process.execPath, [cli, "update"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const output = { stdout: "", stderr: "" };
  child.stdout.on("data", (chunk) => (output.stdout += chunk));
  child.stderr.on("data", (chunk) => (output.stderr += chunk));
  const closed = once(child, "close") as Promise<[number | null]>;
  return { child, output, closed };
}

async function took({ output, closed }: ReturnType<typeof update>, commit: string) {
  assert.equal((await closed)[0], 0, output.stderr);
  assert.equal(taken(), commit);
}

test("an update waits for the whole periodic run", limit, async () => {
  const commit = fresh("periodic-first");
  writeFileSync(gate("periodic"), "");
  startPeriodic("periodic-first");
  await until(() => started("periodic").length, "the periodic check");

  writeFileSync(gate("update"), "");
  const waiting = update();
  const line = `waiting for the project's periodic full run of ${commit} (process ${newestRun().pid}) to end`;
  await until(() => waiting.output.stdout.includes(line), "the update to wait");
  assert.deepEqual(started("update"), []);

  rmSync(gate("periodic"));
  await passed();
  await until(() => started("update").length, "the update check");
  rmSync(gate("update"));
  await took(waiting, commit);
  assert.deepEqual(lines().map((entry) => entry.split(" ", 2).join(" ")), [
    ...Array(2).fill(["start periodic", "end periodic"]).flat(),
    ...Array(2).fill(["start update", "end update"]).flat(),
  ]);
});

test("a periodic run waits for the checks of an update", limit, async () => {
  const commit = fresh("update-first");
  writeFileSync(gate("update"), "");
  const holding = update();
  await until(() => started("update").length, "the update check");

  startPeriodic("update-first");
  const line = `waiting for the checks of \`churn update\` to ${commit} (process ${holding.child.pid}) to end`;
  await until(() => runLog().includes(line), "the periodic run to wait");
  assert.deepEqual(started("periodic"), []);

  rmSync(gate("update"));
  await took(holding, commit);
  await passed();
  assert.ok(!lines().includes("overlap"));
});

test("a periodic run ends the check of a killed update before its own", limit, async () => {
  const before = taken();
  fresh("killed-update");
  writeFileSync(gate("update"), "");
  writeFileSync(stubborn("update"), "");
  const holding = update();
  await until(() => started("update").length, "the update check");
  holding.child.kill("SIGKILL");
  await holding.closed;

  startPeriodic("killed-update");
  // It waits for the check that the update left.
  await until(() => waitingRun(CHURN_STATE_DIR!, repo) === mainHead(), "the marker");
  await passed();
  assert.equal(started("periodic").length, 2);
  assert.ok(!lines().includes("overlap"));
  assert.equal(taken(), before);
});

test("an update ends the check of a killed periodic run before its own", limit, async () => {
  const commit = fresh("killed-periodic");
  writeFileSync(gate("periodic"), "");
  writeFileSync(stubborn("periodic"), "");
  startPeriodic("killed-periodic");
  await until(() => started("periodic").length, "the periodic check");
  process.kill(Number(newestRun().pid), "SIGKILL");

  await took(update(), commit);
  assert.equal(started("update").length, 2);
  assert.ok(!lines().includes("overlap"));

  // Its one restart.
  rmSync(gate("periodic"));
  assert.equal(churn(["reconcile"]).status, 0);
  await passed(1);
});

const entry = () => {
  const result = churn(["roster", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).fullChecks[0];
};

test("the roster shows a periodic run that waits for an update, and keeps the last results", limit, async () => {
  const good = fresh("roster-pass");
  assert.equal(churn(["full-check", "main"]).status, 0);
  const bad = fresh("roster-fail");
  writeFileSync(join(root, "fail-periodic"), "");
  assert.equal(churn(["full-check", "main"]).status, 1);
  rmSync(join(root, "fail-periodic"));
  const before = entry();
  assert.deepEqual([before.lastPass.commit, before.failingSince.commit, "waitingRun" in before], [good, bad, false]);

  rmSync(ledger);
  writeFileSync(gate("update"), "");
  writeFileSync(gate("periodic"), "");
  const holding = update();
  await until(() => started("update").length, "the update check");
  startPeriodic("roster");
  const waiting = await until(() => {
    const found = entry();
    return found.waitingRun && found;
  }, "the roster to show the wait");
  assert.deepEqual(waiting, { ...before, waitingRun: bad });
  const module = new URL("../../../../herdr-app/mods/churn-roster/full-checks.js", import.meta.url);
  const { fullCheckLines } = await import(module.href);
  assert.deepEqual(fullCheckLines(waiting),
    [...fullCheckLines(before), `Full run of ${bad.slice(0, 7)}: waiting for update checks`]);

  rmSync(gate("update"));
  await took(holding, bad);
  await until(() => started("periodic").length, "the periodic check");
  assert.deepEqual(entry(), before);

  rmSync(gate("periodic"));
  await passed();
});

test("the marker of a killed waiting run is ignored", limit, async () => {
  const commit = fresh("killed-waiter");
  writeFileSync(gate("update"), "");
  const holding = update();
  await until(() => started("update").length, "the update check");
  startPeriodic("killed-waiter");
  await until(() => waitingRun(CHURN_STATE_DIR!, repo) === commit, "the marker");
  process.kill(Number(newestRun().pid), "SIGKILL");
  await until(() => waitingRun(CHURN_STATE_DIR!, repo) === undefined, "the marker to be ignored");

  rmSync(gate("update"));
  await took(holding, commit);
  assert.equal(churn(["reconcile"]).status, 0);
  await passed(1);
});
