import { basename } from "node:path";
import { type Db, rosterRows } from "./db.ts";
import { alive } from "./reconcile.ts";

const short = (commit: unknown) => (commit as string | null)?.slice(0, 7) ?? null;

/** The shape that herdr-app's roster mod reads. */
export function roster(db: Db) {
  const repos = new Map<string, { repo: string; name: string; running: number; orders: object[] }>();
  for (const order of rosterRows(db) as any[]) {
    let repo = repos.get(order.repo);
    if (!repo) repos.set(order.repo, (repo = { repo: order.repo, name: basename(order.repo), running: 0, orders: [] }));
    repo.running += order.tasks.filter((task: any) => task.state === "running").length;
    const merge = order.foremanMerges.find((row: any) => alive(row.pid));
    repo.orders.push({
      order: order.order_id,
      slug: order.slug,
      title: order.title,
      state: order.state,
      reason: order.reason,
      branch: order.branch,
      mergeable: order.mergeable,
      queued: order.queued,
      waitsFor: order.waitsFor,
      autoMerge: merge ? { askedAt: merge.asked_at, doing: merge.doing } : null,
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
