// `churn move-state`: moves a repository's records from the shared state directory to its project's (ADR 0035).
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { type StatePaths, statePaths } from "@churn/journal";
import { copyRecords, type Db, dropRecords, locked, moveRefusal, openDb, recordsOf, transaction } from "./db.ts";
import { loadFactory, mainCheckout } from "./start.ts";

/** Unlike `existsSync`, it finds a dangling link too. */
const found = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Renames `from` to `to`. A killed run has moved some of it already, so two directories are merged. */
function moveInto(from: string, to: string) {
  if (!found(to)?.isDirectory() || !found(from)!.isDirectory()) return renameSync(from, to);
  for (const name of readdirSync(from)) moveInto(join(from, name), join(to, name));
  rmdirSync(from);
}

/** With `keep`, the original stays. */
function moveFolder(from: string, to: string, keep = false) {
  if (!found(from)) return;
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  if (keep) cpSync(from, to, { recursive: true });
  else moveInto(from, to);
}

/** Why the records cannot move to the factory's directory now, or nothing if they can. */
function refusalOf(db: Db, repo: string, factory: string, shared: StatePaths): string | undefined {
  const reason = moveRefusal(db, repo);
  if (reason) return reason;
  // `locked` creates a missing file.
  const held = (path: string) => existsSync(path) && locked(path);
  const { orders, requests } = recordsOf(db, repo);
  for (const order of orders) {
    // `pathsOfOrder` looks only in the directory of the factory that the id names.
    if (order.factory !== factory) return `work order ${order.orderId} is not of the factory ${factory}`;
    if (["wake.lock", "merge.lock"].some((name) => held(join(shared.order(order.slug), name)))) {
      return `work order ${order.orderId} has a wake or a merge at work`;
    }
  }
  const curating = requests.find((id) => held(join(shared.request(id), "curate.lock")));
  return curating && `the curator is running on request ${curating}`;
}

/** Moves the rows and folders, and returns how many work orders and requests it moved. */
function moveRecords(db: Db, repo: string, factory: string, shared: StatePaths, own: StatePaths) {
  // One transaction, so that no order, reply, or request is added meanwhile.
  return transaction(db, () => {
    const { orders, requests } = recordsOf(db, repo);
    const counts = { orders: orders.length, requests: requests.length };
    if (!orders.length && !requests.length) return counts;
    const reason = refusalOf(db, repo, factory, shared);
    if (reason) throw new Error(`cannot move ${repo}: ${reason}`);

    const ids = [...orders.map((order) => order.orderId), ...requests];
    const old = join(shared.root, "orders") + sep;
    const newPath = (path: string) => (path.startsWith(old) ? join(own.root, "orders", path.slice(old.length)) : path);
    const to = openDb(own.db);
    try {
      copyRecords(db, to, ids, newPath);
    } finally {
      to.close();
    }
    for (const { slug, sharedSlug } of orders) moveFolder(shared.order(slug), own.order(slug), sharedSlug);
    for (const id of requests) moveFolder(shared.request(id), own.request(id));
    // Last: rows that are still shared tell the next run what is left to do.
    dropRecords(db, ids);
    return counts;
  });
}

export async function moveState(repoDir?: string): Promise<void> {
  const repo = mainCheckout(repoDir ?? process.cwd());
  const { definition } = await loadFactory(repo);
  const shared = statePaths(process.env);
  const own = statePaths(process.env, definition.id);
  let counts = { orders: 0, requests: 0 };
  // `openDb` would create a missing one.
  if (existsSync(shared.db)) {
    const db = openDb(shared.db);
    try {
      counts = moveRecords(db, repo, definition.id, shared, own);
    } finally {
      db.close();
    }
  }
  console.log(JSON.stringify({ repo, state: own.root, ...counts }));
}
