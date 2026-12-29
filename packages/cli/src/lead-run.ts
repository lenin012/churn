// `churn lead-run`: the lead orders the new work orders of a repository before they start (ADR 0038).
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { StatePaths } from "@churn/journal";
import { admission, assertAdmitted } from "./admission.ts";
import { claimLeadRun, type Db, lock, openDb, queueDigest, runtimeWait } from "./db.ts";
import { currentAuthority, leadSpend } from "./delegated-spend.ts";
import { leadAgainDetached, wakeAfterLead } from "./detach.ts";
import { hasWork, runLead } from "./lead-pi.ts";
import { piAccess } from "./pi.ts";
import { loadFactory } from "./start.ts";
import { pathsOfRepo } from "./state.ts";

function log(text: string) {
  console.log(`${new Date().toISOString()} ${text}`);
}

/** Starts another run of the lead for a repository whose queue has changed, if the lead has something to order. */
export async function askLeadAgain(db: Db, paths: StatePaths, repo: string): Promise<void> {
  // A run that fails drops the lead's waits, and one of a project that waits for a release could not load its factory.
  if (runtimeWait(db, repo) || !hasWork(queueDigest(db, repo)) || await admission(repo)) return;
  try {
    if (!(await loadFactory(repo)).definition.roles.lead) return;
  } catch {
    // The run logs why the factory does not load, and drops the waits.
  }
  leadAgainDetached(paths, repo);
}

export async function leadRun(repo: string, { again = false } = {}): Promise<void> {
  await assertAdmitted(repo);
  const paths = pathsOfRepo(repo);
  const db = openDb(paths.db);
  let unlock: (() => void) | undefined;
  try {
    // One run at a time for a repository.
    const key = createHash("sha256").update(repo).digest("hex").slice(0, 16);
    unlock = lock(join(paths.root, "lead", `${key}.lock`));
    // The hand-ins that arrive during a run are taken together by the next one.
    if (!claimLeadRun(db, repo, process.pid, { again }) && !again) {
      return log(`an earlier run covered the orders of ${repo}`);
    }
    let failed = false;
    try {
      const { definition, config } = await loadFactory(repo);
      const role = definition.roles.lead;
      if (!role) throw new Error("this factory has no lead any more");
      const access = piAccess(config, definition.account, role);
      const delegated = leadSpend(db, () => currentAuthority(repo, definition));
      const waits = await runLead(db, role, { paths, repo, ...access }, { delegated });
      log(waits ? `the lead set the waits ${JSON.stringify(waits)}` : "the lead had nothing to decide");
    } catch (error) {
      log((error as Error).message.replace(/\s*\n\s*/g, " "));
      process.exitCode = 1;
      failed = true;
    }
    // A run that failed holds nothing back.
    await wakeAfterLead(db, paths, repo, process.pid, { failed });
  } finally {
    db.close();
    unlock?.();
  }
}
