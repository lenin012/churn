// The allowance verdict of each worker role, which every start of a worker asks for, and the queued starts that these
// verdicts and the free workers allow. Claude's comes from the provider (ADR 0059), and Codex's from the readings that
// its sessions recorded (ADR 0121).
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AccountAllowance, AllowanceVerdict, FactoryDefinition } from "@churn/contracts";
import type { StatePaths } from "@churn/journal";
import { admission } from "./admission.ts";
import { evaluateAllowance, readAllowance, refreshAllowance } from "./allowance.ts";
import { CODEX_FRESH_MINUTES, codexMeter, type CodexVerdict, evaluateCodexMeter } from "./codex-meter.ts";
import {
  type Db, locked, type QueuedCandidate, queuedCandidates, runningFactories, runtimeWait, type StartAllowance,
  workerHarness, releaseIsolatedRun, formatIsolatedRecovery,
} from "./db.ts";
import { type Factory, loadFactory } from "./start.ts";
import { onChosenHarness } from "./worker-harness.ts";

export const workerRoles = ({ roles, foreman }: FactoryDefinition) =>
  Object.values(roles).filter((role) => role.name !== foreman && !["curator", "lead", "driver"].includes(role.kind));

export function reasonOf(provider: "Claude" | "Codex", verdict: AllowanceVerdict | CodexVerdict): string {
  if (verdict.level === "open") return `the ${provider} allowance is open`;
  const state = `the ${provider} allowance is on ${verdict.level}`;
  const slow = verdict.level === "slow" ? ", so only one task of the factory runs at a time" : "";
  if ("windowMinutes" in verdict) {
    return `${state}: the ${verdict.windowMinutes}-minute window, which resets at ${verdict.until}`;
  }
  if (!("window" in verdict)) return `${state}: there is no fresh, complete reading of it${slow}${provider === "Codex" && verdict.level === "slow" ? ` (fresh for ${CODEX_FRESH_MINUTES} minutes)` : ""}`;
  const { window, model, until } = verdict;
  const reset = until === null ? "whose reset time is unknown" : `which resets at ${until}`;
  return `${state}: the ${window}${model === null ? "" : ` ${model}`} window, ${reset}${slow}`;
}

/** Release capacity and give the ordinary queue its next turn. */
export async function releaseIsolatedAndWake(db: Db, paths: StatePaths, id: string, wake?: typeof import("./detach.ts").wakeQueued) {
  if (!releaseIsolatedRun(db, id)) return false;
  const wakeQueued = wake ?? (await import("./detach.ts")).wakeQueued;
  await wakeQueued(db, paths);
  return true;
}

/** Recover capacity only when the owner is gone and no launch can still be running. */
export async function recoverIsolatedReservations(db: Db, paths: StatePaths, options: {
  ownerGone?: (pid: number) => boolean;
  wake?: typeof import("./detach.ts").wakeQueued;
  report?: (message: string) => void;
} = {}): Promise<boolean> {
  const ownerGone = options.ownerGone ?? ((pid: number) => {
    try { process.kill(pid, 0); return false; } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  });
  const rows = db.prepare(`SELECT r.run_id, r.state, l.owner_pid, l.owner_started, l.checkout, l.launch_state
    FROM isolated_runs r JOIN isolated_run_lifecycle l ON l.run_id = r.run_id
    WHERE l.checkout IS NOT NULL OR r.state != 'released'`).all();
  let freed = false;
  for (const row of rows) {
    // Cleaned up by its run, or removed by the owner.
    if (row.state === "released" && !existsSync(row.checkout as string)) continue;
    if (typeof row.owner_pid !== "number" || row.owner_pid <= 0 || typeof row.owner_started !== "string" || !row.owner_started ||
      !ownerGone(row.owner_pid)) continue;
    const id = row.run_id as string;
    const message = formatIsolatedRecovery(db, id, { pid: row.owner_pid, started: row.owner_started, status: "gone" });
    if (row.launch_state === "never" || row.launch_state === "exited") {
      if (await releaseIsolatedAndWake(db, paths, id, options.wake)) freed = true;
    }
    (options.report ?? console.error)(message);
  }
  return freed;
}

/** Why the role of an order cannot start while the project runs its workers on Codex. */
export const unswitchedReason = (role: string, why: string): string =>
  `the project runs its workers on Codex, and this order's factory cannot run the role "${role}" there: ${why}`;

/**
 * The verdicts of those of `roles` that are workers. One that is on neither Claude nor Codex is open under the key
 * 'none', and nothing is asked for it. It may ask the provider, so it is called outside any transaction. A verdict holds nothing secret.
 */
export async function startAllowances(
  { definition, config, unswitched = {} }: Factory,
  repo: string,
  top: string,
  roles: string[],
): Promise<Record<string, StartAllowance>> {
  const workers = workerRoles(definition).filter((role) => roles.includes(role.name));
  const { account } = definition;
  // A work installation reaches its models through a gateway, which has no subscription allowance to read.
  if (config.side === "work") {
    return Object.fromEntries(workers.map((role) => [role.name, { key: "none", level: "open", reason: "" }]));
  }
  let entry: AccountAllowance | undefined;
  if (workers.some((role) => role.harness.type === "claude-code" && !Object.hasOwn(unswitched, role.name))) {
    try {
      entry = await refreshAllowance(top, config, account, repo);
    } catch {
      // The cause is dropped, because it may hold a secret. The cache keeps the holds.
      try {
        entry = readAllowance(top, account);
      } catch {
        entry = undefined;
      }
    }
  }
  const at = new Date();
  return Object.fromEntries(
    workers.map((role): [string, StartAllowance] => {
      if (Object.hasOwn(unswitched, role.name)) {
        return [role.name, { key: "none", level: "hold", reason: unswitchedReason(role.name, unswitched[role.name]!) }];
      }
      if (role.harness.type === "codex") {
        const verdict = evaluateCodexMeter(codexMeter(top, account), at);
        const key = JSON.stringify(["codex", account]);
        return [role.name, { key, level: verdict.level, reason: reasonOf("Codex", verdict) }];
      }
      if (role.harness.type !== "claude-code") return [role.name, { key: "none", level: "open", reason: "" }];
      const { model } = role.harness;
      const verdict = evaluateAllowance(entry, config.allowance.claude, model, at);
      const key = JSON.stringify(["claude", account, model]);
      return [role.name, { key, level: verdict.level, reason: reasonOf("Claude", verdict) }];
    }),
  );
}

/**
 * The queued starts to wake now, oldest first: those that the allowance and the free workers allow together. Each is
 * judged by the role of its task as the factory has it now, not by its stored key. One whose factory or role cannot be
 * resolved is among them and takes no worker, so that its wake blocks it. It may ask the provider, so it is called
 * outside any transaction. The claim of each start still enforces the limits.
 */
export async function eligibleStarts(
  db: Db,
  paths: StatePaths,
  { except = [], skipLocked = false }: { except?: string[]; skipLocked?: boolean } = {},
): Promise<QueuedCandidate[]> {
  const candidates = () =>
    queuedCandidates(db).filter(
      ({ orderId, slug }) =>
        !except.includes(orderId) && !(skipLocked && locked(join(paths.order(slug), "wake.lock"))),
    );
  // By repository and pin, because each pin has its own factory. One whose factory does not load has none.
  const keyOf = ({ repo, homeCommit }: QueuedCandidate) => JSON.stringify([repo, homeCommit]);
  const factories = new Map<string, { factory: Factory; allowance: Record<string, StartAllowance> } | undefined>();
  for (const [key, queued] of Map.groupBy(candidates(), keyOf)) {
    const { repo, homeCommit } = queued[0]!;
    // A refused repository's starts stay queued, with no wake that would block them.
    // So do those of one that waits for a release.
    if (runtimeWait(db, repo) || (await admission(repo, undefined, homeCommit))) continue;
    try {
      const factory = onChosenHarness(await loadFactory(repo, homeCommit), workerHarness(db, repo)?.harness);
      // With every worker taken, no start needs a verdict, so the provider is not asked.
      const free = runningFactories(db).length < factory.definition.limits.workers;
      const roles = free ? queued.map((candidate) => candidate.role) : [];
      factories.set(key, { factory, allowance: await startAllowances(factory, repo, paths.top, roles) });
    } catch {
      factories.set(key, undefined);
    }
  }
  // Read again, and with no await from here, so that the queue agrees with the running tasks.
  const running = runningFactories(db);
  const busy = new Set(running);
  let workers = running.length;
  return candidates().filter((candidate) => {
    const { factory, role } = candidate;
    // One queued meanwhile is left to the next fill.
    if (!factories.has(keyOf(candidate))) return false;
    const found = factories.get(keyOf(candidate));
    if (!found || !workerRoles(found.factory.definition).some((worker) => worker.name === role)) return true;
    const level = found.allowance[role]?.level;
    if (level === "hold" || (level === "slow" && busy.has(factory))) return false;
    if (workers >= found.factory.definition.limits.workers) return false;
    workers++;
    busy.add(factory);
    return true;
  });
}
