// `sf curate`: a request from the owner, and the curator's run on it (ADR 0032).
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type StatePaths, statePaths } from "@sf/journal";
import { runCurator } from "./curator-pi.ts";
import {
  addAnswer, createRequest, type Db, failRequest, finishRequest, lock, openDb, requestById, requestEntries,
  type RequestRow, requestRows, setRunner,
} from "./db.ts";
import { curateDetached } from "./detach.ts";
import { alive } from "./reconcile.ts";
import { loadFactory, mainCheckout } from "./start.ts";

function log(text: string) {
  console.log(`${new Date().toISOString()} ${text}`);
}

/** The factory's definition and its curator role. */
async function curatorOf(repo: string) {
  const { definition } = await loadFactory(repo);
  const role = definition.roles.curator;
  if (!role) {
    throw new Error(
      "this factory has no curator. Add .factory/workers/curator/worker.md with harness type pi, a model and instructions.",
    );
  }
  return { definition, role };
}

/** Starts the curator's run on a request in the background, and makes it the request's runner. */
function startRun(paths: StatePaths, db: Db, requestId: string) {
  const pid = curateDetached(paths, requestId);
  if (pid !== undefined) setRunner(db, requestId, pid);
}

/** There is no daemon, so a run that was killed is noticed here. The row is read before its pid is tested. */
function failKilled(db: Db) {
  for (const { requestId, state, runnerPid } of requestRows(db)) {
    if (state === "running" && !alive(runnerPid)) {
      failRequest(db, requestId, "the curator's run ended without a result", runnerPid);
    }
  }
}

export async function curateNew(options: { textFile: string; repo?: string }): Promise<void> {
  const repo = mainCheckout(options.repo ?? process.cwd());
  await curatorOf(repo);
  const text = readFileSync(options.textFile, "utf8");

  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  const requestId = createRequest(db, { repo, text });
  console.log(JSON.stringify({ request: requestId }));
  startRun(paths, db, requestId);
  db.close();
}

export function curateAnswer(requestId: string, textFile: string): void {
  const text = readFileSync(textFile, "utf8");
  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  // So that a request whose run was killed can be answered.
  failKilled(db);
  addAnswer(db, requestId, text);
  console.log(JSON.stringify({ request: requestId }));
  startRun(paths, db, requestId);
  db.close();
}

/**
 * What this run tells pi: the answers that no result has followed, and the request until there is a result.
 *
 * The prefix keeps pi from reading a leading @ or - as a file or a flag. A run that failed may not have saved its
 * session, so its part is sent again. (If pi already has some of that text, it sees it twice, which is harmless.)
 */
function promptFor(text: string, entries: RequestRow["entries"]): string {
  const unanswered = entries.slice(entries.findLastIndex((entry) => entry.kind !== "answer") + 1);
  return [
    ...(unanswered.length === entries.length ? [`Request from the owner:\n\n${text}`] : []),
    ...unanswered.map((entry) => `The owner answered:\n\n${entry.text}`),
  ].join("\n\n");
}

export async function curateRun(requestId: string): Promise<void> {
  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  let unlock: (() => void) | undefined;
  try {
    // Before the lock, which would make a folder for an unknown request.
    requestById(db, requestId);
    unlock = lock(join(paths.request(requestId), "curate.lock"));
    const { repo, text, state } = requestById(db, requestId);
    if (state !== "running") return log(`request ${requestId} is ${state}`);
    log(`curate ${requestId}`);
    try {
      const { definition, role } = await curatorOf(repo);
      const entries = requestEntries(db, requestId);
      const answers = entries.filter((entry) => entry.kind === "answer").map((entry) => entry.text as string);
      const run = { state: paths.root, id: requestId, repo, prompt: promptFor(text, entries), answers };
      // Only tests set SF_PI. A stand-in on PATH would lose to a real pi beside Node, whose folder spawnPi puts first.
      const result = await runCurator(role, definition.curator, run, { command: process.env.SF_PI });
      finishRequest(db, requestId, result);
      log(`the curator ended with ${result.kind}`);
    } catch (error) {
      const reason = (error as Error).message.replace(/\s*\n\s*/g, " ");
      failRequest(db, requestId, reason);
      log(reason);
      process.exitCode = 1;
    }
  } finally {
    db.close();
    unlock?.();
  }
}

export function curateList(): void {
  const db = openDb(statePaths(process.env).db);
  failKilled(db);
  const requests = requestRows(db).map(({ requestId, repo, text, state, reason, createdAt, updatedAt, entries }) => (
    { request: requestId, repo, name: basename(repo), text, state, reason, createdAt, updatedAt, entries }
  ));
  db.close();
  console.log(JSON.stringify({ requests }));
}
