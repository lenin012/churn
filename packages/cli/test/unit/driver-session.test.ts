import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { driverSessionsOf, openDb } from "../../src/db.ts";
import { recordDriverHook } from "../../src/driver.ts";

test("driver hook records the first observation and refreshes a resumed session's locator", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-driver-session-"));
  try {
    const path = join(root, "project", "churn.sqlite");
    const otherPath = join(root, "other", "churn.sqlite");
    const repo = join(root, "canonical-repo");
    const absent = join(root, "absent.jsonl");
    const later = join(root, "later.jsonl");
    const first = "2026-12-01T00:00:00.000Z";
    const second = "2026-12-02T00:00:00.000Z";
    recordDriverHook(JSON.stringify({ session_id: "session", transcript_path: absent }), path, repo, first);
    let db = openDb(path);
    assert.deepEqual(driverSessionsOf(db, repo), [{ repo, sessionId: "session", startedAt: first, transcriptPath: absent }]);
    assert.deepEqual(driverSessionsOf(db, join(root, "other-repo")), []);
    db.close();
    recordDriverHook(JSON.stringify({ session_id: "session", transcript_path: later }), path, repo, second);
    db = openDb(path);
    assert.deepEqual(driverSessionsOf(db, repo), [{ repo, sessionId: "session", startedAt: first, transcriptPath: later }]);
    db.close();
    db = openDb(otherPath);
    assert.deepEqual(driverSessionsOf(db, repo), []);
    db.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("invalid hook input does not create state or replace a locator", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-driver-invalid-"));
  try {
    const path = join(root, "project", "churn.sqlite");
    const repo = join(root, "repo");
    for (const input of ["{", "null", "{}", JSON.stringify({ session_id: "", transcript_path: "/a" }),
      JSON.stringify({ session_id: "s", transcript_path: "relative" })]) {
      recordDriverHook(input, path, repo, "2026-12-01T00:00:00.000Z");
    }
    assert.equal(existsSync(path), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
