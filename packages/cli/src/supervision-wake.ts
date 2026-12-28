// `churn supervise-run`: the one-shot run that moves a repository's delegated work on, then ends (ADR 0079).
import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { assertAdmitted } from "./admission.ts";
import { failKilled } from "./curate.ts";
import { delegatedSubjects, lock, locked, openDb, pendingIntents } from "./db.ts";
import { resolveIntent, type Supervisor } from "./delegated-blockers.ts";
import { dbDirs } from "./state.ts";
import { project } from "./supervision-state.ts";

const PASSES = 20;

function log(text: string) {
  console.log(`${new Date().toISOString()} ${text}`);
}

/** `stand` holds what tests stand in for. */
export async function superviseRun(repo: string, stand: Omit<Supervisor, "db" | "paths"> = {}): Promise<void> {
  await assertAdmitted(repo);
  for (const paths of dbDirs()) {
    const db = openDb(paths.db);
    let unlock: (() => void) | undefined;
    try {
      if (!delegatedSubjects(db, repo).length) continue;
      const path = join(paths.root, "supervision", `${createHash("sha256").update(repo).digest("hex").slice(0, 16)}.lock`);
      // Waited for in turns, since `lock` itself would stop this whole process.
      while (locked(path)) await sleep(100);
      unlock = lock(path);

      // Each intent is tried once: one that failed stays pending for the next run.
      const tried = new Set<string>();
      const resolvePending = async () => {
        let found = false;
        for (const id of pendingIntents(db, repo)) {
          if (tried.has(id)) continue;
          tried.add(id);
          found = true;
          try {
            await resolveIntent({ ...stand, db, paths }, id);
          } catch (error) {
            log(`intent ${id}: ${(error as Error).message}`);
          }
        }
        return found;
      };
      for (let pass = 0; pass < PASSES; pass++) {
        // First what a killed run left, which neither the settling nor the projection may overtake.
        const left = await resolvePending();
        failKilled(db, repo);
        project(db, repo, stand.now);
        const found = await resolvePending();
        project(db, repo, stand.now);
        if (!left && !found) break;
      }
    } finally {
      db.close();
      unlock?.();
    }
  }
}
