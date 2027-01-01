import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claimAttempt, fileProof, hasPassingProof, openDb, type Proof, recordProof } from "../../src/db.ts";

test("merge proof reuse requires the candidate, home, command and whole passing merge proof", () => {
  const root = mkdtempSync(join(tmpdir(), "churn-proof-identity-"));
  const db = openDb(join(root, "proofs.sqlite"));
  try {
    const runDir = join(root, "worker");
    const claim = claimAttempt(db, {
      factory: "t", repo: "/repo", slug: "proof", title: "proof", goal: "g", definitionHash: "h",
      role: "implementer", checks: [], minutes: 1, lastRunDir: 0, runDir: () => runDir, homeCommit: "home",
    });
    assert.ok("attemptId" in claim);
    const proof: Proof & { homeCommit: string | null } = {
      name: "test", commit: "candidate", command: "run test", exitCode: 0, passed: true, timedOut: false,
      logPath: join(root, "merge", "test.log"), outputSha256: "hash", homeCommit: "home",
    };
    const cases: [string, Partial<typeof proof>, boolean][] = [
      ["matching", {}, true],
      ["candidate", { commit: "other" }, false],
      ["home", { homeCommit: "other" }, false],
      ["null home", { homeCommit: null }, false],
      ["command", { command: "other" }, false],
      ["failed", { passed: false, exitCode: 1 }, false],
      ["worker", { logPath: join(runDir, "test.log") }, false],
      ["file", { name: fileProof("test", "test/example.test.ts") }, false],
    ];
    for (const [name, change, expected] of cases) {
      db.prepare("DELETE FROM proofs").run();
      recordProof(db, claim.attemptId, { ...proof, ...change });
      assert.equal(hasPassingProof(db, "t/proof", "test", "candidate", "merge", {
        commit: "home", command: "run test",
      }), expected, name);
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
