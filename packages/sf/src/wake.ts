// `sf wake`: handles the events of one work order, then exits (ADR 0026).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { HcDriver } from "@sf/contracts";
import { createHcDriver } from "@sf/hc";
import { type StatePaths, statePaths } from "@sf/journal";
import {
  blockIfIdle, blockOrder, type Db, type Event, failRun, lock, mergeDecided, type MergeFailure, mergeRefusal, nextEvent, openDb,
  type Order, orderById, orderHistory, setNotStarted, setStarter, setTerminal, settleEvent, unstartedAttempt, wasDecided,
} from "./db.ts";
import { mergeDetached } from "./detach.ts";
import { runPi } from "./pi.ts";
import { eventPrompt } from "./prompt.ts";
import { reconcile } from "./reconcile.ts";
import { launchAttempt, loadFactory, terminalName } from "./start.ts";

const CLOSING_MS = 30_000;
const LOG_LINES = 40;

function log(text: string) {
  for (const line of text.split("\n")) console.log(`${new Date().toISOString()} ${line}`);
}

/** Asks the model about one event. Returns the last line it said. */
async function ask(db: Db, paths: StatePaths, order: Order, event: Event): Promise<string> {
  const { definition } = await loadFactory(order.repo);
  const roles = Object.fromEntries(
    Object.values(definition.roles)
      .filter((role) => role.name !== definition.foreman)
      .map((role) => {
        const checks = Object.values(definition.stages).flatMap((stage) => (stage.role === role.name ? stage.checks : []));
        return [role.name, { minutes: role.limits.minutes, checks: [...new Set(checks)] }];
      }),
  );
  const { attempts, workers } = definition.limits;
  const context = {
    state: paths.root,
    order: order.orderId,
    slug: order.slug,
    event: event.eventId,
    wakePid: process.pid,
    roles,
    attempts,
    workers,
    merge: definition.merge.policy === "auto",
  };
  const prompt = eventPrompt(orderHistory(db, order.orderId), event, { roles: Object.keys(roles), attempts });
  return runPi(definition.roles[definition.foreman]!, context, prompt);
}

const tail = (path: string) => readFileSync(path, "utf8").replace(/\n$/, "").split("\n").slice(-LOG_LINES).join("\n");

const failedCheck = (what: string, logPath: string) => `## ${what}. The end of its log:\n\n~~~~\n${tail(logPath)}\n~~~~`;

/** The terminal of an earlier attempt may still be closing, and holds the name. */
async function freeName(hc: HcDriver, name: string) {
  for (const deadline = Date.now() + CLOSING_MS; Date.now() < deadline; await sleep(100)) {
    if (!(await hc.list({})).some((t) => t.name === name && t.state !== "finished")) return;
  }
}

/** Starts the worker of the attempt that the event claimed, unless it has been started. */
async function startClaimed(db: Db, hc: HcDriver, paths: StatePaths, order: Order, event: Event) {
  const attempt = unstartedAttempt(db, event.eventId);
  if (!attempt) return;
  const { attemptId: id, role, checks, runDir, startedAt } = attempt;
  // A wake killed after hc made the terminal did not write it down.
  const [made] = await hc.list({ "sf.state": paths.root, "sf.attempt": id }, { all: true });
  if (made) return setTerminal(db, id, made.address);

  setStarter(db, id);
  try {
    const factory = await loadFactory(order.repo);
    const merge: MergeFailure | undefined = event.kind === "merge_failed" ? event.payload : undefined;
    const { target } = factory.definition.merge;
    const brief = [
      attempt.brief.trim(),
      ...(attempt.note ? [`## Note\n\n${attempt.note}`] : []),
      ...attempt.failedChecks.map((check) => failedCheck(`The last attempt failed the check \`${check.name}\``, check.logPath)),
      ...(merge?.cause === "check" ? merge.checks : []).map((check) =>
        failedCheck(`The merge failed the check \`${check.name}\` on the commit rebased onto ${target}`, check.logPath),
      ),
    ].join("\n\n");
    await freeName(hc, terminalName(order.slug, role));
    const claimed = { id, order: order.slug, role, repo: order.repo, title: order.title, brief, checks, runDir, startedAt };
    const terminal = await launchAttempt({ db, hc, paths, factory }, claimed);
    log(`started ${id} on terminal ${terminal}`);
  } catch (error) {
    const reason = (error as Error).message;
    // launchAttempt has marked it, unless the failure came before it.
    setNotStarted(db, id, reason);
    blockOrder(db, order.orderId, reason);
    log(`could not start ${id}: ${reason}`);
  }
}

export async function wake(orderId: string): Promise<void> {
  const paths = statePaths(process.env);
  const db = openDb(paths.db);
  const hc = createHcDriver();
  let unlock: (() => void) | undefined;
  try {
    const { slug } = orderById(db, orderId);
    unlock = lock(join(paths.order(slug), "wake.lock"));
    log(`wake ${orderId}`);
    await reconcile(db, hc, paths);

    let said = "";
    for (let event: Event | undefined; (event = nextEvent(db, orderId)); ) {
      const order = orderById(db, orderId);
      // A merged order has nothing left to decide.
      if (order.state !== "merged" && !wasDecided(db, event.eventId)) {
        log(`asking the foreman about ${event.eventId}`);
        try {
          said = await ask(db, paths, order, event);
        } catch (error) {
          const reason = `foreman failed: ${(error as Error).message.replace(/\s*\n\s*/g, " ")}`;
          failRun(db, orderId, event.eventId, reason);
          log(reason);
          return;
        }
        log(`the foreman says: ${said}`);
      }
      await startClaimed(db, hc, paths, order, event);
      // The merge takes the order's lock, so it runs once this wake has ended.
      if (mergeDecided(db, event.eventId) && !mergeRefusal(db, orderId, "foreman")) mergeDetached(paths, order, "foreman");
      settleEvent(db, event.eventId);
    }
    const reason = `foreman took no action: ${said}`;
    if (blockIfIdle(db, orderId, reason)) log(reason);
  } catch (error) {
    log((error as Error).message);
    process.exitCode = 1;
  } finally {
    await hc.close();
    db.close();
    unlock?.();
  }
}
