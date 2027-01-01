import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CheckSpec, Role } from "@churn/contracts";
import { createHcDriver } from "@churn/hc";
import { assertAttemptAdmitted } from "./admission.ts";
import { lateSessionBinding, observeRoleSettlement, placementFailure, runAgent } from "./attempt.ts";
import { type TrialChecks, trialChecksPath } from "./check.ts";
import { keepCodexMeter } from "./codex-meter.ts";
import { isolatedCheckoutIntent, isolatedDiagnostic, isolatedLaunchState, openDb, reserveIsolatedRun, startIsolatedRun } from "./db.ts";
import { orderGit } from "./order-git.ts";
import { prepareFreshRoleLaunch, trustedAdapter, workerChecks, writeShim, type AttemptRecord, type Factory } from "./start.ts";
import { pathsForNew } from "./state.ts";
import { releaseIsolatedAndWake, startAllowances } from "./worker-allowance.ts";
import { reviewOutcomes } from "./review.ts";

export async function consumeReleased<T, R>(run: () => Promise<R>, release: () => Promise<void>, consume: (result: R) => Promise<T>): Promise<T> {
  let result: R;
  try { result = await run(); } finally { await release(); }
  return consume(result);
}

/** Runs one fresh worker while the checkout remains available to its consumer. */
export async function runIsolatedRole<T>(options: {
  factory: Factory; repo: string; commit: string; role: Role; brief: string;
  signal?: AbortSignal;
  reviewPatch?: string;
  /** The checks that the worker may ask for, as far as its role may run them. Without them it has none. */
  checks?: Record<string, CheckSpec>;
  /** Told once the worker's process exists. */
  launched?: () => void;
  consume: (result: Awaited<ReturnType<typeof observeRoleSettlement>>, checkout: { id: string; worktree: string;
    runDir: string; transcriptPath?: string; transcriptOffset?: number }) => Promise<T>;
  boundaries?: {
    paths?: typeof pathsForNew; adapter?: Parameters<typeof trustedAdapter>[3];
    hc?: typeof createHcDriver; run?: typeof runAgent; admit?: typeof assertAttemptAdmitted;
    observe?: typeof observeRoleSettlement;
  };
}): Promise<T> {
  const { factory, repo, commit, role, brief, consume, boundaries = {} } = options;
  const paths = (boundaries.paths ?? pathsForNew)(repo, factory.definition.id);
  const db = openDb(paths.db);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  if (options.signal) {
    options.signal.addEventListener("abort", cancel);
    if (options.signal.aborted) cancel();
  } else for (const signal of signals) process.on(signal, cancel);
  const cancelled = () => { if (controller.signal.aborted) throw new Error("isolated run cancelled"); };
  const id = randomUUID();
  const effectiveFactory = { ...factory, definition: { ...factory.definition, roles: { ...factory.definition.roles, [role.name]: role } } };
  const allowance = async () => {
    const value = (await startAllowances(effectiveFactory, repo, paths.top, [role.name]))[role.name];
    if (!value) throw new Error(`no worker allowance for role "${role.name}"`);
    return value;
  };
  let reserved = false;
  try {
    cancelled();
    const trusted = await trustedAdapter(factory, role.name, repo, boundaries.adapter, role);
    cancelled();
    reserveIsolatedRun(db, { id, factory: factory.definition.id, repo, allowance: await allowance(), workers: factory.definition.limits?.workers });
    reserved = true;
    return await withIsolatedCheckout(repo, commit, async (checkout) => {
      cancelled();
      const runDir = realpathSync(join(checkout.worktree, ".."));
      if (options.reviewPatch) orderGit(["-C", checkout.worktree, "apply", "--binary", "--"],
        { input: options.reviewPatch, stdio: ["pipe", "pipe", "pipe"] });
      const briefPath = join(runDir, "brief.md");
      writeFileSync(briefPath, brief);
      const layered = factory.definition.layeredChecks?.enabled || undefined;
      // A trial is in no lane, so "unit" is the only check whose files an implementer may name.
      const { checks, named } = workerChecks(role,
        Object.entries(structuredClone(options.checks ?? {})).map(([name, spec]) => ({ name, ...spec })), layered, ["unit"]);
      const prepared = await prepareFreshRoleLaunch(factory, trusted, {
        repo, worktree: checkout.worktree, runDir, briefPath, message: "start", churnPath: paths.churn,
        actionsServer: fileURLToPath(new URL("./codex-worker-actions.ts", import.meta.url)), home: factory.home,
        namesFilesOf: named.length ? named : undefined, isolatedChecks: checks.length ? true : undefined,
      }, () => ({ runId: id, sessionId: randomUUID() }));
      cancelled();
      const startedAt = new Date().toISOString();
      const record: AttemptRecord = {
        id, role: role.name, harness: role.harness.type, model: role.harness.model, effort: role.harness.effort,
        gateway: factory.config.side === "work" && role.harness.type === "claude-code" || undefined,
        repo, worktree: checkout.worktree, branch: "", base: commit, definition: factory.hash, limits: role.limits,
        checks, account: factory.definition.account, secrets: role.secrets, argv: prepared.launch.argv,
        env: prepared.launch.env, setup: role.harness.type === "codex" && role.setupCommands.length ? role.setupCommands : undefined,
        transcriptPath: prepared.launch.transcriptPath,
        transcriptOffset: prepared.launch.transcriptPath ? statSync(prepared.launch.transcriptPath, { throwIfNoEntry: false })?.size : undefined,
        sessionId: prepared.sessionId, startedAt, homeCommit: factory.homeCommit,
        ...(options.reviewPatch !== undefined ? { review: { outcomes: reviewOutcomes, change: commit, findings: { version: 1 as const, earlier: [] } } } : {}),
      };
      if (checks.length) {
        const trial: TrialChecks = {
          id, repo, worktree: checkout.worktree, base: commit, account: record.account, homeCommit: record.homeCommit,
          harness: record.harness, checks, layered, testLine: role.kind === "verify" || undefined,
          factory: factory.definition.id, names: role.kind === "implement" ? named : "any",
        };
        writeFileSync(trialChecksPath(runDir), `${JSON.stringify(trial, null, 2)}\n`, { mode: 0o600 });
        writeShim(paths.churn);
      }
      const late = "announcedSession" in trusted.adapter ? lateSessionBinding(trusted.adapter, async (session) => {
        Object.assign(record, session);
      }) : undefined;
      const hc = (boundaries.hc ?? createHcDriver)();
      return consumeReleased(async () => {
        try {
          isolatedLaunchState(db, id, "never", "pending");
          const ended = await (boundaries.run ?? runAgent)(record, runDir, hc, () => {}, () => {}, () => {}, async () => true, async () => {
            cancelled();
            await (boundaries.admit ?? assertAttemptAdmitted)(record);
            cancelled();
            const refusal = startIsolatedRun(db, id, await allowance());
            cancelled();
            if (refusal) throw new Error(refusal);
            return true;
          }, late, controller.signal, { cwd: checkout.worktree, launched: options.launched ?? (() => {}) });
          isolatedLaunchState(db, id, "pending", "exited");
          cancelled();
          return await (boundaries.observe ?? observeRoleSettlement)(record, ended, startedAt, { observeAllowance: () => keepCodexMeter(paths.top, record) });
        } finally { await hc.close(); }
      }, async () => {
        await releaseIsolatedAndWake(db, paths, id);
        reserved = false;
      }, (result) => consume(result, { ...checkout, runDir, transcriptPath: record.transcriptPath, transcriptOffset: record.transcriptOffset }));
    }, (worktree) => isolatedCheckoutIntent(db, id, worktree), (error) => isolatedDiagnostic(db, id, String(error)));
  } finally {
    try { if (reserved) await releaseIsolatedAndWake(db, paths, id); } finally {
      db.close();
      if (options.signal) options.signal.removeEventListener("abort", cancel);
      else for (const signal of signals) process.off(signal, cancel);
    }
  }
}

/** A failure to make `path` is a placement failure, in git's words where it has some. */
function placed<T>(path: string, make: () => T): T {
  try {
    return make();
  } catch (error) {
    const { stderr, message } = error as Error & { stderr?: string | Buffer };
    throw placementFailure(path, String(stderr ?? "").trim() || message);
  }
}

/** Holds a detached checkout only for the lifetime of the consumer. */
export async function withIsolatedCheckout<T>(
  repo: string, commit: string, consume: (checkout: { id: string; worktree: string }) => Promise<T>,
  intent: (worktree: string) => void = () => {}, diagnostic: (error: unknown) => void = () => {},
): Promise<T> {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error("a full commit ID is required");
  const git = (...args: string[]) => orderGit(["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  if (git("rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`) !== commit) {
    throw new Error(`not a commit: ${commit}`);
  }
  // Beside the repository, as the worktrees of orders are, so that the same trees admit it and the repository stays clean.
  const prefix = join(dirname(realpathSync(repo)), ".churn-isolated-");
  const dir = placed(prefix, () => mkdtempSync(prefix));
  const worktree = join(dir, "checkout");
  const id = dir.slice(dir.lastIndexOf("churn-isolated-") + "churn-isolated-".length);
  let added = false;
  let failure: unknown;
  try {
    intent(worktree);
    placed(worktree, () => git("worktree", "add", "--detach", "--", worktree, commit));
    added = true;
    return await consume({ id, worktree });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors: unknown[] = [];
    if (added) {
      try { git("worktree", "remove", "--force", "--", worktree); } catch (error) { errors.push(error); }
    }
    if (!errors.length) {
      try { rmSync(dir, { recursive: true, force: true }); } catch (error) { errors.push(error); }
    }
    if (errors.length) {
      const error = new AggregateError(failure === undefined ? errors : [failure, ...errors], "isolated checkout cleanup failed");
      diagnostic(error);
      throw error;
    }
  }
}
