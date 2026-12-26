// `sf check`: the checks of a running attempt's task, asked for by its worker (ADR 0033).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertNamed, filesTree, passOrRun, pickFiles, readSelections, saveSelection } from "./checks.ts";
import { lock, openDb } from "./db.ts";
import type { AttemptRecord } from "./start.ts";
import { pathsOfRun } from "./state.ts";

const TAIL_LINES = 20;
const TAIL_CHARS = 200;

export async function check(name?: string, files: string[] = []): Promise<void> {
  const { SF_ATTEMPT: runDir, SF_CHECK_ENV: checkEnv } = process.env;
  if (!runDir || !checkEnv) throw new Error("`sf check` works only inside an attempt");
  const record: AttemptRecord = JSON.parse(readFileSync(join(runDir, "attempt.json"), "utf8"));
  if (!record.checks.length) throw new Error("the task of this attempt has no checks");
  const checks = record.checks.filter((check) =>
    name === undefined ? check.workerDefault !== false : check.name === name,
  );
  if (name !== undefined && !checks.length) {
    throw new Error(`unknown check "${name}"; the checks of this task are: ${record.checks.map((c) => c.name).join(", ")}`);
  }
  if (files.length && !checks[0]!.runFiles) throw new Error(`${name} takes no files`);
  const env: NodeJS.ProcessEnv = JSON.parse(checkEnv);

  const db = openDb(pathsOfRun(runDir).db);
  // Two calls at once would run the same check twice.
  const unlock = lock(join(runDir, "check.lock"));
  try {
    // Before anything runs, so that the attempt's end has the selection even when this call is cut off.
    if (name !== undefined && checks[0]!.runFiles) {
      if (files.length) assertNamed(checks[0]!, record.worktree, filesTree(record.worktree, runDir), files);
      await saveSelection(runDir, name, files);
    }
    const selections = readSelections(runDir);
    for (const [i, check] of checks.entries()) {
      const tree = filesTree(record.worktree, runDir);
      // By tree, so that a run on other files leaves the log of a recorded pass.
      const logDir = join(runDir, "checks", tree.slice(0, 7));
      const picked = check.runFiles && (await pickFiles(check, record, tree, selections.get(check.name) ?? []));
      const results = await passOrRun(db, record.id, check, {
        worktree: record.worktree, runDir, tree, logDir, env, files: picked, quiet: true,
      });
      // The files of one run share its verdict and log.
      const [ran, ...others] = results.filter((result) => result.ran);
      if (ran) {
        const verdict = ran.timedOut ? "timed out" : ran.passed ? "passed" : "failed";
        const on = picked ? ` on ${others.length + 1} files` : "";
        console.log(`${check.name} ${verdict}${on}, log ${ran.logPath}`);
      }
      const failed = results.find((result) => !result.passed);
      if (!failed) continue;
      // The whole output would fill the worker's context; the log has it all.
      const output = readFileSync(failed.logPath, "utf8").replace(/\n$/, "");
      if (output) console.log(output.split("\n").slice(-TAIL_LINES).map((line) => line.slice(0, TAIL_CHARS)).join("\n"));
      const rest = checks.slice(i + 1).map((c) => c.name);
      if (rest.length) console.log(`not run: ${rest.join(", ")}`);
      process.exitCode = 1;
      break;
    }
  } finally {
    unlock();
    db.close();
  }
}
