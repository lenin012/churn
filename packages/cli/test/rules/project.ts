// A project of its own for each rules test: a database, a repository with a factory, and ways to make and start orders.
import { commands, live, newPid, piRuns, printed, root } from "./no-process.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { HcDriver, HcTerminal } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import {
  addTask, claimAttempt, claimTask, createOrder, finishAttempt, nextEvent, openDb, setLeadWaits, settleEvent, waitsFor,
} from "../../src/db.ts";
import { reconcile } from "../../src/reconcile.ts";

const worker = (role: string) => `---
description: The ${role} of the test factory.
workerRole: ${role}
---
Do what the brief says.
`;
const onPi = (name: string, role = "") => `---
description: The ${name} of the test factory.
${role}harness:
  type: pi
  model: fake/fake
---
You are the ${name} of the test factory.
`;

const factory = {
  "factory.yaml": `schemaVersion: "0.2.0"
name: test
description: A factory for tests.
codeForges: [github]
repositories:
  - owner: example
    name: test
workerDefaults:
  harness:
    type: stub
    model: none
x-churn:
  id: t
  account: personal
  merge:
    target: main
  limits:
    attempts: 2
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      to: end
`,
  "workers/foreman/worker.md": onPi("foreman", "workerRole: foreman\n"),
  "workers/planner/worker.md": worker("spec"),
  "workers/implementer/worker.md": worker("custom"),
};

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

type Extra = Partial<Parameters<typeof createOrder>[1]>;

/** An hc without terminals, but for what a test gives it. */
export const hcWith = (own: Partial<Pick<HcDriver, "list" | "kill">> = {}) =>
  ({ list: async (): Promise<HcTerminal[]> => [], kill: async () => {}, ...own }) as unknown as HcDriver;

export function project(t: TestContext, { lead = false } = {}) {
  const dir = mkdtempSync(join(root, "project-"));
  Object.assign(process.env, { CHURN_STATE_DIR: join(dir, "state"), CHURN_CONFIG_DIR: join(dir, "config") });
  write(join(dir, "config", "config.yaml"), "accounts:\n  personal: {}\n");
  /** A repository with the factory. */
  const repository = (name: string) => {
    for (const [path, text] of Object.entries(factory)) write(join(dir, name, ".factory", path), text);
    if (lead) write(join(dir, name, ".factory/workers/lead/worker.md"), onPi("lead"));
    return join(dir, name);
  };
  const repo = repository("repo");
  const paths = statePaths(process.env, "t");
  const db = openDb(paths.db);
  t.after(() => db.close());
  for (const list of [commands, piRuns, printed]) list.length = 0;

  const all = (sql: string, ...values: string[]) => db.prepare(sql).all(...values).map((row) => ({ ...row }));
  const order = (slug: string, extra: Extra = {}) =>
    createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra });
  const claims = { attempts: 3, workers: 100, minutes: { implementer: 1, planner: 1 }, lastRunDir: () => 0 };
  const runDir = (id: string) => join(dir, id);
  /** Asks to start a task, as the foreman does, or with `fromQueue` as the wake of a queued start does. */
  const start = (orderId: string, eventId: string, extra: { n?: number; attempts?: number; fromQueue?: boolean } = {}) =>
    claimTask(db, { ...claims, orderId, n: 1, eventId, starterPid: newPid(), runDir, ...extra });
  const started = (...args: Parameters<typeof start>) => {
    const claimed = start(...args);
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    return claimed.attemptId;
  };
  /** Asks to start a role, as `churn start` does. */
  const direct = (slug: string, role = "implementer") => {
    const claimed = claimAttempt(db, {
      factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role, checks: [], minutes: 1,
      lastRunDir: 0, runDir,
    });
    assert.ok("attemptId" in claimed);
    return claimed.attemptId;
  };
  const withTask = (slug: string, extra?: Extra) => {
    const made = order(slug, extra);
    addTask(db, made.orderId, { role: "implementer", brief: "b", checks: [] });
    return made;
  };
  return {
    db, dir, repo, repository, paths, all, order, withTask, start, started, direct,
    attempts: (orderId: string) => all("SELECT attempt_id FROM attempts WHERE order_id = ?", orderId).length,
    queued: () => all("SELECT order_id, n FROM queued_starts").map(({ order_id, n }) => `${order_id}#${n}`),
    unsettled: (orderId: string) =>
      all("SELECT event_id FROM events WHERE order_id = ? AND settled_at IS NULL", orderId).map((row) => row.event_id),
    settleAll(orderId: string) {
      for (let event; (event = nextEvent(db, orderId)); ) settleEvent(db, event.eventId);
    },
    pass: (attemptId: string) => finishAttempt(db, attemptId, true),
    /** The orders that this one waits for, each with the reason of the lead. */
    waits: (orderId: string) => waitsFor(db, orderId).map((wait) => [wait.order, wait.reason]),
    leadWaits: (waits: Record<string, string[]>, reason = "why") =>
      setLeadWaits(db, repo, Object.entries(waits).map(([order, waitsFor]) => ({ order, waitsFor, reason }))),
    /** The commands that a reconcile starts. */
    async reconciled(hc = hcWith()) {
      commands.length = 0;
      await reconcile(db, hc, paths);
      return commands.splice(0).sort();
    },
  };
}

/** Runs a command that reports its failure in the exit code of this process, and returns that code. */
export async function exitCode(run: () => Promise<void>): Promise<number> {
  const before = process.exitCode;
  process.exitCode = 0;
  try {
    await run();
    return Number(process.exitCode);
  } finally {
    process.exitCode = before;
  }
}

/** Runs `check` with random numbers from 0 to below `n`, once for each fixed seed. A failure names its seed. */
export function forSeeds(count: number, check: (random: (n: number) => number, seed: number) => void) {
  for (let seed = 1; seed <= count; seed++) {
    let state = seed;
    const random = (n: number) => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), state | 1);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
      return ((mixed ^ (mixed >>> 14)) >>> 0) % n;
    };
    try {
      check(random, seed);
    } catch (error) {
      throw new Error(`failed with seed ${seed}: ${(error as Error).message}`, { cause: error });
    }
  }
}

/** Whether `from` reaches `to` over one edge or more. */
export function reaches(edges: [from: string, to: string][], from: string, to: string): boolean {
  const seen = new Set<string>();
  for (const next = [from]; next.length; ) {
    const at = next.pop()!;
    for (const [a, b] of edges) {
      if (a !== at || seen.has(b)) continue;
      if (b === to) return true;
      seen.add(b);
      next.push(b);
    }
  }
  return false;
}

export { commands, doubles, live, newPid, piRuns, printed } from "./no-process.ts";
