import { waitMessage } from "../wait-message.ts";
import { factoryAllowanceRefusal, type StartAllowance } from "./attempt-claims.ts";
import { type Db, now, transaction } from "./connection.ts";
import { runtimeWait } from "./runtime-waits.ts";
import { startTime } from "./locks.ts";

export function reserveIsolatedRun(db: Db, run: { id: string; factory: string; repo: string; allowance?: StartAllowance; workers?: number }) {
  return transaction(db, () => {
    const wait = runtimeWait(db, run.repo);
    if (wait) throw new Error(`${waitMessage(wait)}. No attempt was started.`);
    const reason = factoryAllowanceRefusal(db, run.factory, run.allowance);
    if (reason) throw new Error(reason);
    const busy = db.prepare("SELECT (SELECT COUNT(*) FROM tasks WHERE state = 'running') + (SELECT COUNT(*) FROM isolated_runs WHERE state != 'released') AS n").get()!;
    if (run.workers !== undefined && Number(busy.n) >= run.workers) throw new Error("no free worker capacity");
    db.prepare("INSERT INTO isolated_runs (run_id, factory, repo, state, created_at) VALUES (?, ?, ?, 'reserved', ?)")
      .run(run.id, run.factory, run.repo, now());
    const started = startTime(process.pid);
    if (!started) throw new Error("cannot identify isolated run owner");
    db.prepare("INSERT INTO isolated_run_lifecycle (run_id, owner_pid, owner_started, launch_state) VALUES (?, ?, ?, 'never')")
      .run(run.id, process.pid, started);
  });
}

export function isolatedCheckoutIntent(db: Db, id: string, checkout: string): void {
  if (!db.prepare("UPDATE isolated_run_lifecycle SET checkout = ? WHERE run_id = ? AND checkout IS NULL AND launch_state = 'never'")
    .run(checkout, id).changes) throw new Error(`cannot record checkout for isolated run ${id}`);
}

export function isolatedLaunchState(db: Db, id: string, from: "never" | "pending", to: "pending" | "exited"): void {
  if (!db.prepare("UPDATE isolated_run_lifecycle SET launch_state = ? WHERE run_id = ? AND launch_state = ?")
    .run(to, id, from).changes) throw new Error(`cannot update launch state for isolated run ${id}`);
}

/** Whether the worker of this run, in this checkout, may still be running. */
export function isolatedRunLive(db: Db, id: string, repo: string, checkout: string): boolean {
  return !!db.prepare(`SELECT 1 FROM isolated_runs r JOIN isolated_run_lifecycle l ON l.run_id = r.run_id
    WHERE r.run_id = ? AND r.repo = ? AND l.checkout = ? AND r.state = 'running' AND l.launch_state = 'pending'`)
    .get(id, repo, checkout);
}

export function isolatedDiagnostic(db: Db, id: string, diagnostic: string): void {
  db.prepare("UPDATE isolated_run_lifecycle SET diagnostic = ? WHERE run_id = ?").run(diagnostic, id);
}

export function formatIsolatedRecovery(db: Db, id: string, owner: {
  pid: number; started: string; status: "gone" | "live" | "reused" | "unknown";
}): string {
  const row = db.prepare(`SELECT r.state, l.owner_pid, l.owner_started, l.checkout, l.launch_state
    FROM isolated_runs r LEFT JOIN isolated_run_lifecycle l ON l.run_id = r.run_id WHERE r.run_id = ?`).get(id);
  if (!row) return `Isolated run ${id}: record not found; owner not verified.`;
  const details = `Isolated run ${id}: state ${row.state}; checkout ${row.checkout === null ? "none recorded" : JSON.stringify(row.checkout)}.`;
  if (!row.owner_pid || !row.owner_started || owner.pid !== row.owner_pid || owner.started !== row.owner_started || owner.status !== "gone") {
    return `${details} Owner not verified gone.`;
  }
  if (row.launch_state === "pending") return `${details} Owner verified gone; worker exit is unverified, so retain checkout and capacity.`;
  return row.checkout === null
    ? `${details} Owner verified gone; no recorded checkout to remove.`
    : `${details} Owner verified gone; the owner may remove the recorded checkout by hand.`;
}

/** Evidence is supplied by the recovery caller; an unknown observation never grants ownership. */
export function isolatedRecoveryEligibility(db: Db, id: string, evidence: {
  owner: { pid: number; started: string; status: "gone" | "live" | "reused" | "unknown" };
  checkout?: { repo: string; path: string; identity: "verified" | "mismatch" | "unknown" };
}): { eligible: true; repo: string; checkout: string | null } | { eligible: false; reason: string } {
  const row = db.prepare(`SELECT r.repo, l.owner_pid, l.owner_started, l.checkout, l.launch_state
    FROM isolated_runs r JOIN isolated_run_lifecycle l ON l.run_id = r.run_id WHERE r.run_id = ?`).get(id);
  if (!row) return { eligible: false, reason: "missing lifecycle record" };
  if (!row.owner_pid || !row.owner_started) return { eligible: false, reason: "missing owner identity" };
  if (evidence.owner.pid !== row.owner_pid || evidence.owner.started !== row.owner_started) {
    return { eligible: false, reason: "owner identity unverified" };
  }
  if (evidence.owner.status !== "gone") return { eligible: false, reason: `owner ${evidence.owner.status}` };
  if (row.launch_state === "pending") return { eligible: false, reason: "ambiguous pending launch" };
  if (row.launch_state !== "never" && row.launch_state !== "exited") return { eligible: false, reason: "unknown launch state" };
  const repo = row.repo as string;
  const checkout = row.checkout as string | null;
  if (checkout !== null && (!evidence.checkout || evidence.checkout.repo !== repo || evidence.checkout.path !== checkout ||
    evidence.checkout.identity !== "verified")) return { eligible: false, reason: "checkout identity unverified" };
  return { eligible: true, repo, checkout };
}

export function recheckIsolatedRun(db: Db, id: string, allowance: StartAllowance): string | undefined {
  return transaction(db, () => {
    const run = db.prepare("SELECT factory, repo FROM isolated_runs WHERE run_id = ? AND state = 'reserved'").get(id);
    if (!run) return `isolated run ${id} is not reserved`;
    const wait = runtimeWait(db, run.repo as string);
    return wait ? waitMessage(wait) : factoryAllowanceRefusal(db, run.factory as string, allowance, { run: id });
  });
}

export function startIsolatedRun(db: Db, id: string, allowance: StartAllowance): string | undefined {
  return transaction(db, () => {
    const reason = recheckIsolatedRun(db, id, allowance);
    if (reason) return reason;
    db.prepare("UPDATE isolated_runs SET state = 'running' WHERE run_id = ?").run(id);
    return undefined;
  });
}

export function releaseIsolatedRun(db: Db, id: string): boolean {
  return transaction(db, () => db.prepare("UPDATE isolated_runs SET state = 'released', released_at = ? WHERE run_id = ? AND state != 'released'")
    .run(now(), id).changes > 0);
}
