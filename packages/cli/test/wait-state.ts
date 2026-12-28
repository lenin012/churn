// What a test waits on, read from the records, lock files and process table without starting a `churn` command.
//
// - A started wake takes its lock a moment after its command returns. To wait for one, read `wakesLogged` before the
//   action, then wait for a higher count and `!waking`.
// - To show that a command started nothing, use `drained` after the command returns. A free lock does not prove it.
// - `pending` can stay true for held, waiting, blocked and merged orders. Use the order's state there.
// - Never poll `churn roster` or `mergeUnderWay`: the roster can reconcile and restart a merge, and both can start `ps`.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { alive, locked } from "../src/db.ts";
import { PROJECT_STATE_DIR, until } from "./env.ts";

export interface MergeRow {
  pid: number;
  doing: "waiting" | "checking";
  asked_by: "owner" | "foreman";
  restarted: number;
}

const orderDir = (order: string, state: string) => join(state, "orders", order.slice(order.indexOf("/") + 1));

function first(state: string, statement: string, id: string): object | undefined {
  const db = new DatabaseSync(join(state, "churn.sqlite"), { readOnly: true, timeout: 5_000 });
  try {
    const row = db.prepare(statement).get(id);
    return row && { ...row };
  } finally {
    db.close();
  }
}

export const mergeRow = (order: string, state = PROJECT_STATE_DIR) =>
  first(state, "SELECT pid, doing, asked_by, restarted FROM merges WHERE order_id = ?", order) as MergeRow | undefined;

export const requestRow = (id: string, state = PROJECT_STATE_DIR) =>
  first(state, "SELECT state, reason, runner_pid FROM requests WHERE request_id = ?", id) as
    | { state: string; reason: string | null; runner_pid: number }
    | undefined;

/** Whether no run will change the request: it has left `running`, or its runner is gone, which a read then records. */
export function requestEnded(id: string, state = PROJECT_STATE_DIR): boolean {
  const row = requestRow(id, state);
  return row !== undefined && (row.state !== "running" || !alive(row.runner_pid));
}

export const orderState = (order: string, state = PROJECT_STATE_DIR) =>
  (first(state, "SELECT state FROM orders WHERE order_id = ?", order) as { state: string } | undefined)?.state;

/** Whether an asked merge is over: the order is blocked, or merged with its row gone, after its branch. */
export const landed = (order: string, state = PROJECT_STATE_DIR) =>
  orderState(order, state) === "blocked" || (orderState(order, state) === "merged" && !mergeRow(order, state));

/** A killed merge leaves its row, so a row alone does not mean that it runs. */
export function merging(order: string, state = PROJECT_STATE_DIR): boolean {
  const row = mergeRow(order, state);
  return row !== undefined && alive(row.pid);
}

/** `locked` creates the file, so it is asked only about one that is there. */
const held = (path: string) => existsSync(path) && locked(path);

export const waking = (order: string, state = PROJECT_STATE_DIR) => held(join(orderDir(order, state), "wake.lock"));

export const pending = (order: string, state = PROJECT_STATE_DIR) =>
  first(state, "SELECT 1 FROM events WHERE order_id = ? AND settled_at IS NULL", order) !== undefined;

// The merge is asked twice, because a wake can add its row just before it releases its lock.
export const idle = (order: string, state = PROJECT_STATE_DIR) =>
  !merging(order, state) && !waking(order, state) && !merging(order, state);

export function wakesLogged(order: string, state = PROJECT_STATE_DIR): number {
  const log = join(orderDir(order, state), "wake.log");
  if (!existsSync(log)) return 0;
  return readFileSync(log, "utf8").split("\n").filter((line) => line.endsWith(` wake ${order}`)).length;
}

export const exited = (pids: number[]) => until(() => !pids.some(alive), `the processes ${pids.join(", ")} to end`);

export function refCommit(repo: string, ref: string): string | undefined {
  const loose = join(repo, ".git", ref);
  if (existsSync(loose)) return readFileSync(loose, "utf8").trim();
  const packed = join(repo, ".git/packed-refs");
  if (!existsSync(packed)) return undefined;
  return readFileSync(packed, "utf8").split("\n").find((line) => line.endsWith(` ${ref}`))?.split(" ")[0];
}

export function leadRunning(repo: string, state = PROJECT_STATE_DIR): boolean {
  const key = createHash("sha256").update(repo).digest("hex").slice(0, 16);
  return held(join(state, "lead", `${key}.lock`));
}

/** Waits until no process matches the pattern. */
export async function drained(pattern: string) {
  await until(async () => {
    const found = spawnSync("pgrep", ["-f", pattern], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
    if (!found.length) return true;
    await exited(found);
    return false;
  }, `the processes that match ${pattern} to end`);
}
