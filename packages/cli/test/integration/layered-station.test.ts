// With layered checks, only a check of level `full` waits in the test line, and an implementer also runs unit files.
import { churn, finished, git, hc, json, makeRepo, PROJECT_STATE_DIR, repo, root, started, until, worker } from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createClaudeCodeAdapter } from "@churn/agents";
import { directorySource, loadDefinition } from "@churn/definition";
import { createOrder, joinLine, lineTickets, openDb, removeTicket } from "../../src/db.ts";
import { integrationLane, integrationWorker } from "../integration-lane.ts";

const ledger = join(root, "ran");
const stage = (name: string, role: string, checks: string) => `    ${name}:
      worker: ${role}
      prompt: Do the work.
      x-churn: { checks: [${checks}] }
      to: end
`;
const check = (name: string, level: string, more: object = {}) =>
  `    ${name}: ${JSON.stringify({ run: `echo ${name} >> ${ledger}`, level, ...more })}\n`;
const files = { files: "test/unit/*.t", run: `sh -c 'echo "files $*" >> ${ledger}' sh` };

makeRepo({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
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
  layeredChecks: { enabled: true }
  checks:
${check("typecheck", "station")}${check("unit", "station", { runFiles: files })}${check("rules", "station")}${check("integration", "full")}  lanes:
${integrationLane("critic")}blueprint:
  worker: foreman
  start:
    to: code
  stages:
${stage("code", "coder", "typecheck, unit, rules, integration")}${stage("spike", "spiker", "typecheck, unit, rules, integration")}${stage("read", "critic", "typecheck, unit")}`,
  ".factory/workers/foreman/worker.md": worker("foreman"),
  ".factory/workers/coder/worker.md": worker("implement"),
  ".factory/workers/spiker/worker.md": worker("custom"),
  ".factory/workers/critic/worker.md": worker("review"),
  ...integrationWorker,
  "test/unit/old.t": "old\n",
});

function proofs(order: string): string[] {
  const db = new DatabaseSync(join(PROJECT_STATE_DIR, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    return db.prepare("SELECT name FROM proofs WHERE order_id = ? ORDER BY rowid").all(`t/${order}`)
      .map((row) => row.name as string);
  } finally {
    db.close();
  }
}

const clearLedger = () => writeFileSync(ledger, "");
const ran = () => readFileSync(ledger, "utf8").split("\n").filter(Boolean);

/** The `churn check` of the worker of an attempt, called directly. */
const asked = (runDir: string, ...names: string[]) =>
  churn(["check", ...names], { CHURN_WORKER: "1", CHURN_ATTEMPT: runDir, CHURN_CHECK_ENV: JSON.stringify(process.env) });

/** `churn start` in a factory with lanes needs a lane for a new order, so each order is made first, with none. */
function start(role: string, order: string, script: string) {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug: order, title: order, goal: "g", direct: true, definitionHash: "",
    });
    // Without its input the order is worked by hand, so no attempt's end wakes the foreman.
    db.prepare("DELETE FROM events WHERE order_id = ?").run(orderId);
  } finally {
    db.close();
  }
  return started(role, order, `${script}\nsay Done.\\nOUTCOME: done`);
}

async function run(role: string, order: string, script: string) {
  clearLedger();
  const attempt = start(role, order, script);
  return { ...attempt, done: await finished(attempt.terminal) };
}

/** Runs `run` while another merge is first in the test line. */
async function held(run: (inLine: () => number, release: () => void) => Promise<void>) {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    // A ticket names a work order. A cancelled one is never woken.
    const { orderId } = createOrder(db, {
      factory: "t", repo, slug: "ahead", title: "Ahead", goal: "Hold the line.", direct: true, definitionHash: "",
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

test("station checks run while the line is held, and a full check waits for it", async () => {
  await held(async (inLine, release) => {
    clearLedger();
    const { terminal, runDir } = start("spiker", "asked", "write test/unit/a.t a\nchurn check");
    await until(() => inLine() === 2, "the full check to join the test line");
    assert.deepEqual(ran(), ["typecheck", "files test/unit/a.t", "rules"]);
    assert.equal(json(runDir, "attempt.json").layered, true);

    release();
    const done = await finished(terminal);
    assert.equal(done.labels["churn.proofs"], "passed", await hc.read(terminal, 50));
    // The end of the attempt ran nothing again.
    assert.deepEqual(ran(), ["typecheck", "files test/unit/a.t", "rules", "integration"]);
    assert.deepEqual(proofs("asked"), ["typecheck", "unit -- test/unit/a.t", "rules", "integration"]);
    assert.equal(inLine(), 0);
  });
});

test("at the end of an attempt, a full check without a pass waits for the line", async () => {
  await held(async (inLine, release) => {
    clearLedger();
    const { terminal } = start("spiker", "unasked", "write test/unit/b.t b");
    await until(() => inLine() === 2, "the end of the attempt to join the test line");
    assert.deepEqual(ran(), ["typecheck", "files test/unit/b.t", "rules"]);

    release();
    const done = await finished(terminal);
    assert.equal(done.labels["churn.proofs"], "passed", await hc.read(terminal, 50));
    assert.deepEqual(ran(), ["typecheck", "files test/unit/b.t", "rules", "integration"]);
    assert.equal(inLine(), 0);
  });
});

test("an implementer runs the typecheck and unit files, picked or named, and never waits", async () => {
  await held(async (inLine) => {
    const { done, runDir } = await run("coder", "coded", "churn check");
    assert.equal(done.labels["churn.proofs"], "passed");
    assert.deepEqual(ran(), ["typecheck"]);
    assert.deepEqual(json(runDir, "attempt.json").checks.map((c: { name: string }) => c.name), ["typecheck", "unit"]);

    clearLedger();
    const named = asked(runDir, "unit", "test/unit/old.t");
    assert.equal(named.status, 0, named.stderr);
    assert.deepEqual(ran(), ["files test/unit/old.t"]);

    for (const name of ["rules", "integration"]) {
      const refused = asked(runDir, name);
      assert.equal(refused.status, 1, name);
      assert.match(refused.stderr, new RegExp(`unknown check "${name}"; the checks of this task are: typecheck, unit\n`));
    }
    assert.equal(inLine(), 1);
  });
});

test("the end of an implementer's attempt records only file proofs for unit", async () => {
  const { done } = await run("coder", "proved", "write test/unit/c.t c\nchurn check unit test/unit/old.t");
  assert.equal(done.labels["churn.proofs"], "passed");
  assert.deepEqual(proofs("proved"), ["typecheck", "unit -- test/unit/c.t", "unit -- test/unit/old.t"]);
  assert.ok(!ran().includes("unit"));
});

test("a reviewer has no check to run", async () => {
  const { runDir } = await run("critic", "read", "churn check");
  assert.deepEqual(json(runDir, "attempt.json").checks, []);
  assert.match(asked(runDir, "unit").stderr, /the task of this attempt has no checks/);
});

test("an implementer may name files only for its one check with files", async () => {
  const loaded = await loadDefinition(directorySource(repo));
  assert.ok(loaded.ok);
  const allowed = async (namesFilesOf?: "unit" | "integration") => {
    const runDir = mkdtempSync(join(root, "adapter-"));
    const briefPath = join(runDir, "brief.md");
    writeFileSync(briefPath, "# Run\n");
    await createClaudeCodeAdapter(process.env).prepare({
      runId: "t/adapter/coder/1", role: loaded.definition.roles.coder!, worktree: repo, runDir, briefPath,
      sessionId: "11111111-2222-4333-8444-555555555555", message: "start", churnPath: join(root, "state/bin/churn"),
      account: { env: {}, secretEnv: {} }, namesFilesOf,
    });
    const { permissions } = JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8"));
    return (permissions.allow as string[]).filter((rule) => rule.startsWith("Bash(churn check"));
  };

  assert.deepEqual(await allowed(), ["Bash(churn check)"]);
  for (const name of ["unit", "integration"] as const) {
    assert.deepEqual(await allowed(name), ["Bash(churn check)", `Bash(churn check ${name})`, `Bash(churn check ${name} *)`]);
  }
});

test("without the switch, an implementer runs only the typecheck and no attempt is layered", async () => {
  const path = join(repo, ".factory/factory.yaml");
  writeFileSync(path, readFileSync(path, "utf8").replace("enabled: true", "enabled: false"));
  git(repo, "commit", "-q", "-am", "no layers");
  const { done, runDir } = await run("coder", "plain", "write test/unit/d.t d\nchurn check");
  assert.equal(done.labels["churn.proofs"], "passed");
  assert.equal(json(runDir, "attempt.json").layered, undefined);
  assert.deepEqual(proofs("plain"), ["typecheck"]);
  assert.match(asked(runDir, "unit").stderr, /unknown check "unit"/);
});
