// What is said about refused repositories, and that their work is left alone. No model runs.
import {
  CHURN_CONFIG_DIR, churn, git, makeRepo, PROJECT_STATE_DIR, repo, root, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { readFloor } from "../../src/dashboard-data.ts";
import {
  addMerge, claimAttempt, createOrder, type Db, holdOrder, openDb, orderById, setTerminal,
} from "../../src/db.ts";
import { foremanFactory } from "../foreman-factory.ts";

// One worker, so that the queued start needs the place of a dead attempt.
const files = Object.entries(foremanFactory())
  .map(([path, text]) => [path, text.replace("    attempts: 2\n", "    attempts: 2\n    workers: 1\n")]);
makeRepo(Object.fromEntries(files));

// Cloned before any work, so that both have the same factory.
const refused = join(root, "refused");
git(root, "clone", "-q", repo, refused);

const sided = (factories = [repo, refused]) =>
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\nfactories: [${factories.map((path) => `{ path: ${path} }`).join(", ")}]\n` +
      `trees: [{ path: ${repo}, accounts: [personal] }]\naccounts: { personal: {} }\n`,
  );

function using<T>(run: (db: Db) => T): T {
  const db = openDb(statePaths(process.env, "t").db);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const order = (db: Db, of: string, slug: string) =>
  createOrder(db, { factory: "t", repo: of, slug, title: slug, goal: "g", direct: true, definitionHash: "h" }).orderId;

// First, while there is no order and no database.
test("incomplete work settings are named by reconcile and the floor page", { timeout: TEST_LIMIT_MS }, async () => {
  const ran = join(root, "secret-ran");
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    "side: work\n" +
      'accounts: { personal: { env: { ANTHROPIC_BASE_URL: "https://gateway.example.invalid" }, ' +
      "secretEnv: { ANTHROPIC_AUTH_TOKEN: G } } }\n" +
      `secrets: { G: { command: [/bin/sh, -c, "touch ${ran}; echo sesame"] } }\n`,
  );
  const result = churn(["reconcile"]);
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stderr.split("\n").filter((line) => line.startsWith('account "personal"'));
  assert.equal(lines.length, 1, result.stderr);
  assert.match(lines[0]!, /names no pi models/);

  const { warnings } = await readFloor();
  assert.deepEqual(warnings.filter((warning) => warning.startsWith('account "personal"')), lines);
  assert.doesNotMatch(result.stderr + warnings.join("\n"), /gateway\.example|sesame/);
  assert.ok(!existsSync(ran));
});

test("a refused registered repository is named, with and without orders", { timeout: TEST_LIMIT_MS }, async () => {
  sided();
  const commands = [["roster", "--json"], ["reconcile"], ["timing", "--json"]];
  const named = async () => {
    for (const args of commands) {
      const result = churn(args);
      assert.equal(result.status, 0, result.stderr);
      if (args.includes("--json")) JSON.parse(result.stdout);
      const lines = result.stderr.split("\n").filter((line) => line.startsWith(`${refused}: `));
      assert.equal(lines.length, 1, result.stderr);
      assert.match(lines[0]!, /Add a trees: entry/);
    }
    const { warnings } = await readFloor();
    assert.equal(warnings.filter((warning) => warning.startsWith(`${refused}: `)).length, 1, warnings.join("\n"));
    assert.ok(!warnings.some((warning) => /does not load/.test(warning)), warnings.join("\n"));
  };
  await named();
  using((db) => holdOrder(db, order(db, refused, "held"), "owner"));
  await named();
});

test("without a side, the setup warning appears once, and stdout stays JSON", async () => {
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), "accounts: { personal: {} }\n");
  for (const args of [["roster", "--json"], ["timing", "--json"], ["factories", "--json"]]) {
    const result = churn(args);
    assert.equal(result.status, 0, result.stderr);
    JSON.parse(result.stdout);
    assert.equal(result.stderr.split("No side is declared").length - 1, 1, result.stderr);
  }
  const { warnings } = await readFloor();
  assert.equal(warnings.filter((warning) => warning.startsWith("No side is declared")).length, 1);
});

test("reconcile and roster leave a refused repository's work alone", { timeout: TEST_LIMIT_MS }, async () => {
  // A dead process, as the starter of a claim and the runner of a merge.
  const dead = spawnSync(process.execPath, ["-e", ""]).pid!;
  const db = openDb(statePaths(process.env, "t").db);
  const ids = new Map<string, { unhandled: string; queued: string; merging: string; attempted: string; attempt: string }>();
  for (const [of, name] of [[refused, "refused"], [repo, "admitted"]] as const) {
    const unhandled = order(db, of, `${name}-event`);

    const queued = order(db, of, `${name}-queued`);
    db.prepare(
      `INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at)
       VALUES (?, ?, 1, 'implementer', 'b', 'waiting', '[]', '2026-01-01', '2026-01-01')`,
    ).run(`${queued}#1`, queued);
    db.prepare("DELETE FROM events WHERE order_id = ?").run(queued);
    db.prepare("INSERT INTO events (event_id, order_id, kind, payload, created_at) VALUES (?, ?, 'input', ?, '2026-01-01')")
      .run(`${name}-start`, queued, JSON.stringify({ text: "go" }));
    db.prepare("INSERT INTO queued_starts (order_id, n, event_id, queued_at) VALUES (?, 1, ?, '2026-01-01')")
      .run(queued, `${name}-start`);

    const merging = order(db, of, `${name}-merge`);
    holdOrder(db, merging, "owner");
    assert.equal(addMerge(db, merging, "owner", () => dead, { leftover: true }), undefined);

    const attempt = claimAttempt(db, {
      factory: "t", repo: of, slug: `${name}-lost`, title: "t", goal: "g", definitionHash: "h", role: "implementer",
      checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => join(PROJECT_STATE_DIR, "runs", id),
    });
    assert.ok("attemptId" in attempt);
    setTerminal(db, attempt.attemptId, "gone");
    mkdirSync(join(PROJECT_STATE_DIR, "runs", attempt.attemptId), { recursive: true });
    ids.set(name, { unhandled, queued, merging, attempted: `t/${name}-lost`, attempt: attempt.attemptId });
  }
  db.close();
  sided();

  const kept = ids.get("refused")!;
  const goneOn = ids.get("admitted")!;
  const rowsOf = (orderId: string) =>
    using((db) =>
      ["events", "tasks", "attempts", "queued_starts", "merges"].map((table) =>
        db.prepare(`SELECT * FROM ${table} WHERE order_id = ?`).all(orderId).map((row) => ({ ...row }))));
  const before = [kept.unhandled, kept.queued, kept.merging].map(rowsOf);

  for (const args of [["reconcile"], ["roster", "--json"]]) {
    const result = churn(args);
    assert.equal(result.status, 0, result.stderr);
  }
  const slugOf = (id: string) => using((db) => orderById(db, id).slug);
  const log = (id: string, name: string) => existsSync(join(PROJECT_STATE_DIR, "orders", slugOf(id), name));
  await until(() => log(goneOn.unhandled, "wake.log") && log(goneOn.queued, "wake.log"), "the admitted wakes");
  await until(() => log(goneOn.merging, "merge.log"), "the admitted merge");

  for (const id of [kept.unhandled, kept.queued, kept.attempted]) assert.ok(!log(id, "wake.log"), id);
  assert.ok(!log(kept.merging, "merge.log"));
  assert.ok(!existsSync(join(PROJECT_STATE_DIR, "lead")));
  assert.deepEqual([kept.unhandled, kept.queued, kept.merging].map(rowsOf), before);
  // The dead attempt is settled all the same, and frees its worker's place.
  const result = using((db) => db.prepare("SELECT result FROM attempts WHERE attempt_id = ?").get(kept.attempt)!.result);
  assert.notEqual(result, "running");
});
