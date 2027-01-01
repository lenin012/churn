import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addPiRun, createOrder, driverSessionsOf, migrations, openDb, recordDriverSession } from "../../src/db.ts";
import { reportOf, reportText } from "../../src/report.ts";
import { driverSection, driverText } from "../../src/report-driver.ts";

test("a Codex launch without measured usage reports unavailable tokens", () => {
  const section = driverSection([{ repo: "/repo", sessionId: "launch", harness: "codex", startedAt: "2026-01-02T00:00:00Z" }],
    Date.parse("2026-01-01T00:00:00Z"), Date.parse("2026-01-03T00:00:00Z"), { path: "test", models: {} });
  assert.ok(section);
  assert.equal(section.tokens, null);
  assert.equal(JSON.parse(JSON.stringify(section)).tokens, null);
  assert.equal(JSON.parse(JSON.stringify(section)).withoutModel, null);
  assert.match(driverText(section).join("\n"), /  tokens: not recorded/);
  assert.match(driverText(section).join("\n"), /  withoutModel: not recorded/);
  assert.equal(section.partial, true);
  assert.deepEqual(section.codexNotCounted, ["launch"]);
  assert.match(section.codexDisclosure!, /Codex sessions not counted/);
});

test("unreadable Claude sessions report unavailable usage, with or without Codex observations", () => {
  const claude = { repo: "/repo", sessionId: "missing", startedAt: "2026-01-02T00:00:00Z" };
  const codex = { repo: "/repo", sessionId: "launch", harness: "codex" as const, startedAt: claude.startedAt };
  for (const sessions of [[claude], [claude, codex]]) {
    const section = driverSection(sessions, Date.parse("2026-01-01T00:00:00Z"),
      Date.parse("2026-01-03T00:00:00Z"), { path: "test", models: {} });
    assert.ok(section);
    const serialized = JSON.parse(JSON.stringify(section));
    assert.equal(serialized.tokens, null);
    assert.equal(serialized.withoutModel, null);
    const text = driverText(section).join("\n");
    assert.match(text, /  tokens: not recorded/);
    assert.match(text, /  withoutModel: not recorded/);
    assert.match(text, /  unreadableSessions: missing/);
    assert.equal(section.partial, true);
    assert.equal(section.sessions, sessions.length);
    assert.deepEqual(section.unreadableSessions, ["missing"]);
    if (sessions.length === 2) {
      assert.deepEqual(section.codexNotCounted, ["launch"]);
      assert.match(text, /Codex sessions not counted/);
    } else {
      assert.equal(section.codexNotCounted, undefined);
    }
  }
});

test("older usage is reported before first observation and pricing is per entry", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-driver-pricing-"));
  try {
    const transcript = join(root, "session.jsonl");
    const line = (id: string, cache: number) => JSON.stringify({ type: "assistant", timestamp: "2026-01-03T00:00:00.000Z",
      message: { id, model: "known", usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: cache } } }) + "\n";
    writeFileSync(transcript, line("priced", 0) + line("unpriced", 5));
    const section = driverSection([{ repo: root, sessionId: "resumed", startedAt: "2026-01-05T00:00:00.000Z", transcriptPath: transcript }],
      Date.parse("2026-01-01T00:00:00Z"), Date.parse("2026-01-05T00:00:00Z"),
      { path: "test", models: { known: { input_cost_per_token: 1, output_cost_per_token: 2 } } });
    assert.ok(section);
    assert.equal(section.sessions, 1);
    assert.equal(section.byModel.known!.tokens.input, 20);
    assert.equal(section.byModel.known!.tokens.cacheRead, 5);
    assert.equal(section.byModel.known!.listPriceUsd, 14);
    assert.equal(section.byModel.known!.partial, true);
    assert.deepEqual(section.unpricedSessions, ["resumed"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("legacy driver-only databases migrate and Codex observations retain their identity", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-driver-codex-"));
  const env = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "driver-codex-test" });
  try {
    const repo = join(root, "repo");
    const path = join(root, "state/projects/a/churn.sqlite");
    const transcript = join(root, "claude.jsonl");
    const codex = join(root, "codex.jsonl");
    const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
    writeFileSync(transcript, JSON.stringify({ type: "assistant", timestamp: at(2),
      message: { id: "a", model: "known", usage: { input_tokens: 10, output_tokens: 2 } } }) + "\n");
    const old = openDb(path);
    recordDriverSession(old, { repo, sessionId: "same", startedAt: at(1), transcriptPath: transcript });
    old.exec("DROP TABLE codex_driver_sessions");
    old.exec("DROP TABLE task_replacements");
    old.exec("DROP TRIGGER hold_coverage_on_order; DROP TABLE hold_intervals; DROP TABLE hold_coverage");
    old.exec("DROP TABLE isolated_run_lifecycle; DROP TABLE isolated_runs");
    old.exec("ALTER TABLE operations DROP COLUMN follow_up");
    const codexMigration = migrations.findIndex((migration) => migration.includes("CREATE TABLE codex_driver_sessions"));
    assert.notEqual(codexMigration, -1);
    old.prepare("UPDATE schema_version SET version = ?").run(codexMigration);
    old.close();
    const card = { path: "test", models: { known: { input_cost_per_token: 1, output_cost_per_token: 2 } } };
    assert.throws(() => reportOf(repo, Date.parse(at(2)), Date.parse(at(4)), card), /schema version/);
    openDb(path).close();
    const baseline = reportOf(repo, Date.parse(at(2)), Date.parse(at(4)), card, true);
    assert.equal(baseline.driver!.tokens!.input, 10);
    const db = openDb(path);
    recordDriverSession(db, { repo, harness: "codex", sessionId: "same", startedAt: at(2) });
    recordDriverSession(db, { repo, harness: "codex", sessionId: "same", startedAt: at(3), transcriptPath: codex });
    recordDriverSession(db, { repo, harness: "codex", sessionId: "same", startedAt: at(4) });
    assert.deepEqual(driverSessionsOf(db, repo).find((row) => row.harness === "codex"),
      { repo, harness: "codex", sessionId: "same", startedAt: at(2), transcriptPath: codex });
    db.close();
    writeFileSync(codex, [at(1), at(2), at(2), at(4)].map((timestamp) => JSON.stringify({ timestamp,
      type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 50 } } } })).join("\n"));
    const report = reportOf(repo, Date.parse(at(2)), Date.parse(at(4)), card, true);
    assert.equal(report.driver!.sessions, 2);
    assert.equal(report.driver!.tokens!.input, 10);
    assert.equal(report.driver!.listPriceUsd, 14);
    assert.deepEqual(report.driver!.codexNotCounted, ["same"]);
    assert.match(reportText(report), /Codex sessions not counted/);
    assert.deepEqual(report.usage, baseline.usage);
    assert.deepEqual(report.previous, baseline.previous);
    assert.equal(reportOf(repo, Date.parse(at(3)), Date.parse(at(4)), card).driver, undefined);
    assert.deepEqual(reportOf(repo, Date.parse(at(4)), Date.parse(at(5)), card).driver!.codexNotCounted, ["same"]);
    writeFileSync(codex, "malformed\n");
    assert.deepEqual(reportOf(repo, Date.parse(at(2)), Date.parse(at(3)), card).driver!.codexNotCounted, ["same"]);
  } finally {
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a large transcript does not exceed the function argument limit", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-driver-large-"));
  try {
    const transcript = join(root, "session.jsonl");
    const lines = Array.from({ length: 150_000 }, (_, id) => JSON.stringify({ type: "assistant", timestamp: "2026-01-03T00:00:00.000Z",
      message: { id: String(id), model: "known", usage: { input_tokens: 1, output_tokens: 0 } } }));
    writeFileSync(transcript, lines.join("\n") + "\n");
    const section = driverSection([{ repo: root, sessionId: "long", startedAt: "2026-01-01T00:00:00.000Z", transcriptPath: transcript }],
      Date.parse("2026-01-01T00:00:00Z"), Date.parse("2026-01-05T00:00:00Z"), { path: "test", models: {} });
    assert.equal(section!.tokens!.input, 150_000);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("driver usage is windowed, priced by entry, and separate from factory usage", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-report-driver-"));
  const env = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "report-driver-test" });
  try {
    const repo = join(root, "repo");
    const path = join(root, "state/projects/a/churn.sqlite");
    const transcript = join(root, "session.jsonl");
    const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
    const line = (id: string, day: number, model: string, cache = 0, split = false) => JSON.stringify({ type: "assistant", timestamp: at(day),
      message: { id, model, usage: { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: cache,
        ...(split && { cache_creation: { ephemeral_5m_input_tokens: 1, ephemeral_1h_input_tokens: 2 } }) } } }) + "\n";
    const card = { path: "test", models: { known: { input_cost_per_token: 1, output_cost_per_token: 2,
      cache_creation_input_token_cost: 2, cache_creation_input_token_cost_above_1hr: 3 } } };
    writeFileSync(transcript, line("a", 2, "known", 4, true) + line("b", 3, "unknown") + line("c", 4, "known"));
    const db = openDb(path);
    createOrder(db, { factory: "t", repo, slug: "one", title: "one", goal: "g", direct: false, definitionHash: "" });
    db.prepare("UPDATE orders SET state = 'merged', merged_commit = 'commit', created_at = ?, updated_at = ? WHERE order_id = 't/one'")
      .run(at(1), at(3));
    db.prepare("INSERT INTO outbox (name, data, at) VALUES ('order.merged', ?, ?)")
      .run(JSON.stringify({ id: "t/one" }), at(3));
    addPiRun(db, { kind: "foreman", orderId: "t/one", runId: "run", startedAt: at(2), endedAt: at(3), model: "known",
      tokens: { input: 10, cacheRead: 0, cacheCreation: 0, output: 2 } });
    db.close();
    const baseline = reportOf(repo, Date.parse(at(2)), Date.parse(at(4)), card, true);
    const withSessions = openDb(path);
    recordDriverSession(withSessions, { repo, sessionId: "session", startedAt: at(1), transcriptPath: transcript });
    recordDriverSession(withSessions, { repo, sessionId: "missing", startedAt: at(2), transcriptPath: join(root, "missing") });
    recordDriverSession(withSessions, { repo: "other", sessionId: "other", startedAt: at(2), transcriptPath: transcript });
    withSessions.close();
    const duplicate = openDb(join(root, "state/projects/copy/churn.sqlite"));
    recordDriverSession(duplicate, { repo, sessionId: "session", startedAt: at(1), transcriptPath: transcript });
    duplicate.close();
    const old = openDb(join(root, "state/projects/old/churn.sqlite"));
    old.exec("DROP TABLE driver_sessions; UPDATE schema_version SET version = 1");
    old.close();
    const first = reportOf(repo, Date.parse(at(2)), Date.parse(at(4)), card, true);
    assert.ok(first.driver);
    assert.equal(first.driver.sessions, 2);
    assert.equal(first.driver.tokens!.input, 20);
    assert.equal(first.driver.tokens!.output, 4);
    assert.ok(first.driver.withoutModel);
    assert.equal(first.driver.withoutModel.sessions, 0);
    assert.equal(first.driver.withoutModel.tokens.input, 0);
    assert.equal(first.driver.listPriceUsd, 25);
    assert.equal(first.driver.tokens!.cacheCreation5m, 1);
    assert.equal(first.driver.tokens!.cacheCreation1h, 2);
    assert.equal(first.driver.partial, true);
    assert.deepEqual(first.driver.unreadableSessions, ["missing"]);
    assert.deepEqual(first.driver.unpricedSessions, ["session"]);
    assert.equal(first.driver.byModel.known!.listPriceUsd, 25);
    assert.equal(first.driver.byModel.unknown!.listPriceUsd, null);
    assert.equal(first.driver.oneHourRate, true);
    assert.match(reportText(first), /\nDriver\n/);
    assert.match(reportText(first), /1-hour rate/);
    assert.match(reportText(first), /25 \(partial\)/);
    assert.deepEqual(JSON.parse(JSON.stringify(first)).driver, first.driver);
    const plain = JSON.stringify(reportOf(repo, Date.parse(at(2)), Date.parse(at(4)), card));
    assert.ok(plain.indexOf('"usage":') < plain.indexOf('"driver":'));
    assert.ok(plain.includes('"driver":'));
    const next = reportOf(repo, Date.parse(at(4)), Date.parse(at(5)), card, true);
    assert.equal(next.driver!.sessions, 1);
    assert.equal(next.driver!.tokens!.input, 10);
    appendFileSync(transcript, line("d", 4, "known"));
    assert.equal(reportOf(repo, Date.parse(at(4)), Date.parse(at(5)), card).driver!.tokens!.input, 20);
    const inactive = reportOf(repo, Date.parse(at(5)), Date.parse(at(6)), card);
    assert.equal(inactive.driver, undefined);
    assert.equal("driver" in JSON.parse(JSON.stringify(inactive)), false);
    assert.doesNotMatch(reportText(inactive), /\nDriver\n/);
    const other = reportOf("no-such-repo", Date.parse(at(2)), Date.parse(at(4)), card, true);
    assert.equal(other.driver, undefined);
    assert.equal(reportOf("other", Date.parse(at(2)), Date.parse(at(4)), card).driver!.sessions, 1);
    assert.equal(first.usage.window.listPriceUsdPerLanding, 14);
    assert.deepEqual(first.usage, baseline.usage);
    assert.deepEqual(first.previous, baseline.previous);
  } finally {
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  }
});
