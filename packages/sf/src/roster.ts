import { basename } from "node:path";
import type { rosterRows } from "./db.ts";

const short = (commit: unknown) => (commit as string | null)?.slice(0, 7) ?? null;

/** The shape that herdr-app's roster mod reads. `rows` are those of every database. */
export function roster(rows: ReturnType<typeof rosterRows>) {
  type Repo = { repo: string; name: string; running: number; orders: object[]; features?: object[] };
  const repos = new Map<string, Repo>();
  // The sort is stable, so equal times keep each database's own order.
  const newestFirst = (rows as any[]).toSorted((a, b) => b.created_at.localeCompare(a.created_at));
  for (const order of newestFirst) {
    let repo = repos.get(order.repo);
    if (!repo) repos.set(order.repo, (repo = { repo: order.repo, name: basename(order.repo), running: 0, orders: [] }));
    repo.running += order.tasks.filter((task: any) => task.state === "running").length;
    // The row of the order that lands a feature carries it.
    if (order.feature) {
      const task = order.tasks.at(-1);
      (repo.features ??= []).push({
        feature: order.feature.featureId,
        title: order.feature.title,
        order: order.order_id,
        linePlace: order.linePlace,
        landed: short(order.merged_commit),
        task: task ? { n: task.n, role: task.role, state: task.state } : null,
        // A slice's commit is recorded before its branch moves, so only a merged one has landed.
        slices: order.feature.slices.map((slice: any) => ({
          order: slice.orderId,
          landed: slice.state === "merged" ? short(slice.landingCommit) : null,
        })),
      });
    }
    repo.orders.push({
      order: order.order_id,
      slug: order.slug,
      title: order.title,
      state: order.state,
      reason: order.reason,
      ownerAction: order.ownerAction,
      hold: order.hold,
      branch: order.branch,
      mergeable: order.mergeable,
      queued: order.queued,
      waitsFor: order.waitsFor,
      merge: order.merge,
      linePlace: order.linePlace,
      mergeFailure: order.mergeFailure,
      unreadReply: order.unreadReply,
      foreman: order.foreman,
      mergedCommit: short(order.merged_commit),
      updatedAt: order.updated_at,
      tasks: order.tasks.map((task: any) => ({
        n: task.n,
        role: task.role,
        state: task.state,
        attempts: task.attempts.map((a: any) => ({
          attempt: a.attempt_id,
          terminal: a.terminal,
          result: a.result,
          stoppedBy: a.stopped_by,
          outcome: a.outcome,
          summary: a.summary,
          changedLines: a.changed_lines,
          minutes: a.minutes,
          startedAt: a.started_at,
          endedAt: a.ended_at,
          headCommit: short(a.head_commit),
        })),
        proofs: task.proofs.map((p: any) => ({
          name: p.name,
          passed: Boolean(p.passed),
          timedOut: Boolean(p.timed_out),
          commit: short(p.commit_sha),
          ranAt: p.ran_at,
          logPath: p.log_path,
        })),
      })),
    });
  }
  return { repos: [...repos.values()] };
}
