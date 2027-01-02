import { basename } from "node:path";
import type { AccountAllowance, AllowanceWindow, ProjectHome, UserConfig } from "@churn/contracts";
import { loadUserConfig } from "@churn/definition";
import { evaluateAllowance, readAllowance } from "./allowance.ts";
import { codexHold, codexMeter, freshPercent } from "./codex-meter.ts";
import type { rosterRows, RuntimeWait } from "./db.ts";
import { isApplied, patchCommand } from "./home-patch.ts";
import type { FullCheckStatus } from "./periodic-full-checks.ts";
import { homeOf } from "./project-home.ts";
import { releaseStatus } from "./release-state.ts";
import { type Factory, loadFactory } from "./start.ts";
import { firstOfEach } from "./state.ts";
import { UPDATE_STEP } from "./wait-message.ts";
import { unswitchedReason, workerRoles } from "./worker-allowance.ts";
import { onChosenHarness } from "./worker-harness.ts";

const short = (commit: unknown) => (commit as string | null)?.slice(0, 7) ?? null;

/**
 * Sets on the rows with a queued task the harness that it would run on, `harnessWait` if the chosen harness cannot run
 * its role, and `allowanceHold` if the allowance holds its worker. It reads only the cache and the recorded meter, so no
 * provider is asked. A repository whose factory does not load gets none. `options` are those of `loadFactory`.
 */
export async function addAllowanceHolds(
  rows: ReturnType<typeof rosterRows>,
  top: string,
  options?: { wt: boolean },
): Promise<void> {
  const queued = (rows as any[]).filter((order) => order.queuedRole !== null);
  for (const orders of Map.groupBy(queued, (order) => JSON.stringify([order.repo, order.home_commit])).values()) {
    const { repo, home_commit: pin } = orders[0]!;
    let factory: Factory;
    try {
      factory = onChosenHarness(await loadFactory(repo, pin, options), orders[0]!.workerHarness?.harness);
    } catch {
      continue;
    }
    const { definition, config, unswitched = {} } = factory;
    let entry: AccountAllowance | undefined;
    try {
      entry = readAllowance(top, definition.account);
    } catch {
      // The cause is dropped, because it may hold a secret.
    }
    const at = new Date();
    for (const order of orders) {
      const role = workerRoles(definition).find((worker) => worker.name === order.queuedRole);
      if (!role) continue;
      order.queuedHarness = role.harness.type;
      if (Object.hasOwn(unswitched, role.name)) {
        order.harnessWait = unswitchedReason(role.name, unswitched[role.name]!);
        continue;
      }
      if (config.side === "work") continue;
      if (role.harness.type === "codex") {
        const held = codexHold(codexMeter(top, definition.account), at);
        if (held) {
          order.allowanceHold = {
            role: role.name,
            provider: "codex",
            window: held.window,
            model: null,
            windowMinutes: held.windowMinutes,
            usedPercent: freshPercent(held, at),
            readAt: held.observedAt,
            until: held.resetsAt,
          };
        }
        continue;
      }
      if (role.harness.type !== "claude-code") continue;
      const verdict = evaluateAllowance(entry, config.allowance.claude, role.harness.model, at);
      if (verdict.level !== "hold") continue;
      order.allowanceHold = {
        role: role.name,
        provider: "claude",
        window: verdict.window,
        model: verdict.model,
        ...readingOf(entry, verdict.window!, verdict.model!),
        until: verdict.until,
      };
    }
  }
}

/** What the cached reading says of the window, unless it says nothing or predates the stored hold of it. */
function readingOf(entry: AccountAllowance | undefined, window: AllowanceWindow["window"], model: string | null) {
  const same = (other: Pick<AllowanceWindow, "window" | "model">) => other.window === window && other.model === model;
  const reading = entry?.reading;
  const row = reading?.windows.find(same);
  const since = entry?.holds.find(same)?.since;
  if (!row || (since && Date.parse(reading!.readAt) < Date.parse(since))) return { usedPercent: null, readAt: null };
  return { usedPercent: row.usedPercent, readAt: reading!.readAt };
}

/** What `addHomePatches` sets for a ready patch. Nothing where a usable home has moved on or holds the patch already. */
export function homePatchState(
  home: ProjectHome | undefined,
  { base, patch }: { base: string; patch: string },
  applied: (home: ProjectHome) => boolean,
) {
  if (!home) return { homeUnusable: true };
  if (home.commit !== base || applied(home)) return {};
  return { homePatch: { patch, base, command: patchCommand(home.path, patch) } };
}

/**
 * Sets `homePatch` on the rows whose patch is ready, still fits (the approved commit of the home is its base), and is in
 * no commit of the home yet. Sets `homeUnusable` where the home or the user config cannot be used to tell.
 */
export async function addHomePatches(rows: ReturnType<typeof rosterRows>): Promise<void> {
  const ready = (rows as any[]).filter((order) => order.home_patch?.patch);
  if (!ready.length) return;
  let config: UserConfig;
  try {
    config = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  } catch {
    for (const order of ready) order.homeUnusable = true;
    return;
  }
  for (const order of ready) {
    let home: ReturnType<typeof homeOf>;
    try {
      home = homeOf(config, order.repo);
    } catch {
      // The caller names a home that cannot be used, with its remedy.
    }
    const { base, patch } = order.home_patch;
    Object.assign(order, homePatchState(home, { base, patch },
      (usable) => isApplied(usable, { orderId: order.order_id, base, patch })));
  }
}

/**
 * The roster of the rows of every database, with the allowance holds that the cache under `top` shows, and the runtime
 * release that is selected there. `fullChecks` is that of `fullCheckStatus`, and `waits` the landed runtime waits of
 * every database.
 */
export async function rosterOf(
  rows: ReturnType<typeof rosterRows>,
  top: string,
  fullChecks: FullCheckStatus[] = [],
  waits: RuntimeWait[] = [],
) {
  const shown = firstOfEach(rows, (order: any) => `${order.repo}\n${order.order_id}`);
  await addAllowanceHolds(shown, top);
  await addHomePatches(shown);
  const release = await releaseStatus(top);
  const checked = fullChecks.map(({ repo, lastPass, failingSince, waitingRun }) =>
    ({ repo, lastPass, failingSince, ...(waitingRun && { waitingRun }) }));
  return { ...roster(shown, waits), ...(release && { release }), ...(checked.length > 0 && { fullChecks: checked }) };
}

/**
 * A finished order says little more, so that a long history stays a short answer. Its pending home patch stays, because
 * it still needs the owner's attention.
 */
function shortOrder(found: object) {
  const order = found as any;
  if (order.state !== "merged" && order.state !== "cancelled") return order;
  const { slug, title, state, lane, mergedCommit, updatedAt, unreadReply, homePatch } = order;
  const attemptCount = order.tasks.reduce((count: number, task: any) => count + task.attempts.length, 0);
  return {
    order: order.order, slug, title, state, lane, mergedCommit, updatedAt, unreadReply, attemptCount,
    ...(homePatch && { homePatch }),
  };
}

/** What `churn roster --json` prints of `found`: with `order`, only that work order's record. */
export function rosterView(
  found: Awaited<ReturnType<typeof rosterOf>>,
  { short, order }: { short?: boolean; order?: string },
) {
  if (order !== undefined) {
    const one = found.repos.flatMap((repo) => repo.orders).find((record: any) => record.order === order);
    if (!one) throw new Error(`no work order ${order}`);
    return one;
  }
  if (!short) return found;
  return { ...found, repos: found.repos.map((repo) => ({ ...repo, orders: repo.orders.map(shortOrder) })) };
}

/** The shape that herdr-app's roster mod reads.`rows` and `waits` are those of every database. */
export function roster(rows: ReturnType<typeof rosterRows>, waits: RuntimeWait[] = []) {
  type Repo = {
    repo: string; name: string; running: number; orders: object[]; features?: object[];
    pendingRuntimeUpdate?: { commit: string; reason: string; nextStep: string };
    workerHarness?: { harness: string; changedAt: string };
  };
  const repos = new Map<string, Repo>();
  const repoOf = (path: string) => {
    let repo = repos.get(path);
    if (!repo) repos.set(path, (repo = { repo: path, name: basename(path), running: 0, orders: [] }));
    return repo;
  };
  // Only their records say which harness, so that the roster of a Claude-only project stays as it was.
  const harnessed = new Set(
    (rows as any[])
      .filter((order) => order.workerHarness || order.queuedHarness === "codex" ||
        order.tasks.some((task: any) => task.attempts.some((a: any) => a.harness === "codex")))
      .map((order) => order.repo),
  );
  // The sort is stable, so equal times keep each database's own order.
  const newestFirst = (rows as any[]).toSorted((a, b) => b.created_at.localeCompare(a.created_at));
  for (const order of newestFirst) {
    const repo = repoOf(order.repo);
    const harnesses = harnessed.has(order.repo);
    if (order.workerHarness) repo.workerHarness ??= order.workerHarness;
    /** The harness of a running or queued task, of a project that shows them. */
    const harnessOf = (task: any) => {
      if (!harnesses) return undefined;
      if (task.state === "running") return task.attempts.at(-1)?.harness ?? null;
      return task.n === order.queuedTask ? order.queuedHarness : undefined;
    };
    repo.running += order.tasks.filter((task: any) => task.state === "running").length;
    // The row of the order that lands a feature carries it.
    if (order.feature) {
      const task = order.tasks.at(-1);
      (repo.features ??= []).push({
        feature: order.feature.featureId,
        title: order.feature.title,
        order: order.order_id,
        state: order.state,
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
      lane: order.lane,
      reason: order.reason,
      ownerAction: order.ownerAction,
      hold: order.hold,
      allowanceHold: order.allowanceHold ?? null,
      ...(harnesses && order.harnessWait && { harnessWait: order.harnessWait }),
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
      ...(order.homePatch && { homePatch: order.homePatch }),
      updatedAt: order.updated_at,
      tasks: order.tasks.map((task: any) => ({
        n: task.n,
        role: task.role,
        title: task.brief.trim().split(/\r?\n/, 1)[0].replace(/^#{1,6}\s+/, "").slice(0, 160) || null,
        state: task.state,
        ...(harnessOf(task) !== undefined && { harness: harnessOf(task) }),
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
  for (const { repo, commit, reason } of waits) {
    repoOf(repo).pendingRuntimeUpdate = { commit, reason, nextStep: UPDATE_STEP };
  }
  return { repos: [...repos.values()] };
}
