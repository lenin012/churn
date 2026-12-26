// `sf check`: the checks of a running attempt's task, asked for by its worker (ADR 0033).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { filesTree, passOrRun } from "./checks.ts";
import { lock, openDb } from "./db.ts";
import type { AttemptRecord } from "./start.ts";
import { pathsOfRun } from "./state.ts";

export async function check(name?: string): Promise<void> {
  const { SF_ATTEMPT: runDir, SF_CHECK_ENV: checkEnv } = process.env;
  if (!runDir || !checkEnv) throw new Error("`sf check` works only inside an attempt");
  const record: AttemptRecord = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  if (!record.checks.length) throw new Error("the task of this attempt has no checks");
  const checks = record.checks.filter((check) => name === undefined || check.name === name);
  if (!checks.length) {
    throw new Error(`unknown check "${name}"; the checks of this task are: ${record.checks.map((c) => c.name).join(", ")}`);
  }
  const env: NodeJS.ProcessEnv = JSON.parse(checkEnv);

  const db = openDb(pathsOfRun(runDir).db);
  // Two calls at once would run the same check twice.
  const unlock = lock(join(runDir, "check.lock"));
  try {
    for (const check of checks) {
      const tree = filesTree(record.worktree, runDir);
      // By tree, so that a run on other files leaves the log of a recorded pass.
      const logDir = join(runDir, "checks", tree.slice(0, 7));
      for (const result of await passOrRun(db, record.id, check, { worktree: record.worktree, runDir, tree, logDir, env })) {
        if (result.ran) {
          const verdict = result.timedOut ? "timed out" : result.passed ? "passed" : "failed";
          console.log(`${result.name} ${verdict}, log ${result.logPath}`);
        }
        if (!result.passed) process.exitCode = 1;
      }
    }
  } finally {
    unlock();
    db.close();
  }
}
