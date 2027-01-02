// What the recap reads of one project's records (ADR 0154). It only reads.
import {
  type Db, feedbackRepos, grantRows, readSnapshot, recapRecords, recordRepos, reportRecords, requestRows, rosterRows,
} from "./db.ts";
import { canonical } from "./project-home.ts";
import { groupsOf } from "./report.ts";
import { addHomePatches } from "./roster.ts";
import { runsOf } from "./run-usage.ts";
import { firstOfEach, readDbs, type Unread } from "./state.ts";

/**
 * One database, of the paths that name `project`, or of all paths without one, in one state of it. `known` is what the
 * caller has read in that state already; its rows are kept, not copied.
 */
export function recapRead(
  db: Db, project?: string, known?: { rows: ReturnType<typeof rosterRows>; requests: ReturnType<typeof requestRows> },
) {
  const read = () => {
    // A driver grant may name a path that no order or request records, and so may a feedback note of one project.
    const noted = project === undefined ? [] : feedbackRepos(db);
    const paths = [...new Set([...recordRepos(db), ...grantRows(db).map((grant) => grant.repo), ...noted])]
      .filter((path) => project === undefined || canonical(path) === project);
    const wanted = new Set(paths);
    return {
      repos: paths.map((repo) => ({ repo, report: reportRecords(db, repo), recap: recapRecords(db, repo) })),
      rows: (known?.rows ?? rosterRows(db, { retirement: true })).filter((row) => wanted.has(row.repo)),
      requests: (known?.requests ?? requestRows(db)).filter((request) => wanted.has(request.repo)),
    };
  };
  return db.isTransaction ? read() : readSnapshot(db, read);
}

export type RecapStore = ReturnType<typeof recapRead>;

/** The records of `project` in every database. The first database that has an order or a request wins it. */
export function recapSource(project: string, stores: RecapStore[], unread: Unread[]) {
  const own = stores.map((store) => {
    const repos = store.repos.filter(({ repo }) => canonical(repo) === project);
    const paths = new Set(repos.map(({ repo }) => repo));
    return {
      repos: repos.map((found) => ({ ...found, groups: groupsOf(found.report) })),
      rows: store.rows.filter((row) => paths.has(row.repo)),
      requests: store.requests.filter((request) => paths.has(request.repo)),
    };
  });
  const repos = own.flatMap((store, index) => store.repos.map((found) => ({ ...found, store: index })));
  const groups = firstOfEach(
    repos.flatMap(({ store, groups }) => groups.map((group) => ({ store, group }))),
    ({ group }) => group.key,
  );
  const storeOfOrder = new Map(groups.flatMap(({ store, group }) => group.orders.map(({ orderId }) => [orderId, store])));
  const requests = firstOfEach(
    own.flatMap((store, index) => store.requests.map((request) => ({ store: index, request }))),
    ({ request }) => request.requestId,
  );
  const storeOfRequest = new Map(requests.map(({ store, request }) => [request.requestId, store]));
  const rows = firstOfEach(own.flatMap((store) => store.rows), (row) => row.order_id);
  return {
    project,
    groups: groups.map(({ group }) => group),
    runs: firstOfEach(repos.flatMap(({ report }) => runsOf(report)),
      (run) => JSON.stringify([run.role, run.orderId, run.requestId, run.runId])),
    rows,
    requests: requests.map(({ request }) => request),
    reviews: repos.flatMap(({ store, recap }) => recap.reviews.filter((review) => storeOfOrder.get(review.orderId) === store)),
    failures: repos.flatMap(({ store, recap }) =>
      recap.failures.filter((failure) => storeOfRequest.get(failure.requestId) === store)),
    operations: firstOfEach(repos.flatMap(({ recap }) => recap.operations), (operation) => operation.id),
    carried: repos.flatMap(({ store, recap }) => recap.carried.filter(({ command, target }) =>
      (command === "say" ? storeOfOrder : storeOfRequest).get(target) === store)),
    feedback: repos.flatMap(({ report }) => report.feedback),
    notes: repos.flatMap(({ report }) => report.notes),
    /** What every section misses. */
    gaps: unread.map(({ path, kind }) => `The records in ${path} could not be read (${kind}), so they are missing.`),
    patchGaps: rows.filter((row) => (row as { homeUnusable?: boolean }).homeUnusable).map((row) =>
      `The home patch of ${row.order_id} is not listed: its project home or the user config cannot be used.`),
  };
}

export type RecapSource = ReturnType<typeof recapSource>;

/** `project` is a canonical path. */
export async function readRecap(project: string): Promise<RecapSource> {
  const { found, unread } = readDbs((db) => recapRead(db, project));
  await addHomePatches(found.flatMap((store) => store.rows));
  return recapSource(project, found, unread);
}
