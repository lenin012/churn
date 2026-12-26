// `sf lead-run`: the lead orders the new work orders of a repository before they start (ADR 0038).
import { createHash } from "node:crypto";
import { join } from "node:path";
import { statePaths } from "@sf/journal";
import { claimLeadRun, lock, openDb } from "./db.ts";
import { wakeAfterLead } from "./detach.ts";
import { runLead } from "./lead-pi.ts";
import { loadFactory } from "./start.ts";

function log(text: string) {
  console.log(`${new Date().toISOString()} ${text}`);
}

export async function leadRun(repo: string): Promise<void> {
  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  let unlock: (() => void) | undefined;
  try {
    // One run at a time for a repository.
    const key = createHash("sha256").update(repo).digest("hex").slice(0, 16);
    unlock = lock(join(paths.root, "lead", `${key}.lock`));
    // The hand-ins that arrive during a run are taken together by the next one.
    if (!claimLeadRun(db, repo, process.pid)) return log(`an earlier run covered the orders of ${repo}`);
    try {
      const { definition } = await loadFactory(repo);
      const role = definition.roles.lead;
      if (!role) throw new Error("this factory has no lead any more");
      const waits = await runLead(db, role, { state: paths.root, repo });
      log(waits ? `the lead set the waits ${JSON.stringify(waits)}` : "the lead had nothing to decide");
    } catch (error) {
      log((error as Error).message.replace(/\s*\n\s*/g, " "));
      process.exitCode = 1;
    }
    // A run that failed holds nothing back.
    wakeAfterLead(db, paths, repo, process.pid);
  } finally {
    db.close();
    unlock?.();
  }
}
