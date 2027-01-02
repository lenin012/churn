import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, type spawn } from "node:child_process";
import type { AgentAdapter, FactoryDefinition, LaunchRequest, Role, UserConfig } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { executeRoleProcess, lateSessionBinding, observeRoleSettlement } from "../../src/attempt.ts";
import { type AttemptRecord, type Factory, prepareFreshRoleLaunch, prepareRoleLaunch, trustedAdapter } from "../../src/start.ts";
import { serve } from "../../src/codex-worker-actions.ts";
import { consumeReleased, runIsolatedRole, withIsolatedCheckout } from "../../src/isolated-role-run.ts";
import { formatIsolatedRecovery, isolatedCheckoutIntent, isolatedDiagnostic, isolatedLaunchState, isolatedRecoveryEligibility } from "../../src/db/isolated-runs.ts";
import { recoverIsolatedReservations } from "../../src/worker-allowance.ts";

test("recovery diagnostics name recorded runs without recommending removal for unverified owners", () => {
  const db = openDb(":memory:");
  try {
    reserveIsolatedRun(db, { id: "diagnostic", factory: "t", repo: "/repo" });
    const row = db.prepare("SELECT owner_pid, owner_started FROM isolated_run_lifecycle WHERE run_id = ?").get("diagnostic")!;
    const owner = { pid: row.owner_pid as number, started: row.owner_started as string, status: "gone" as const };
    assert.equal(formatIsolatedRecovery(db, "diagnostic", owner),
      "Isolated run diagnostic: state reserved; checkout none recorded. Owner verified gone; no recorded checkout to remove.");
    isolatedCheckoutIntent(db, "diagnostic", "/tmp/checkout");
    isolatedLaunchState(db, "diagnostic", "never", "pending");
    assert.equal(formatIsolatedRecovery(db, "diagnostic", owner),
      'Isolated run diagnostic: state reserved; checkout "/tmp/checkout". Owner verified gone; worker exit is unverified, so retain checkout and capacity.');
    for (const evidence of [{ ...owner, status: "unknown" as const }, { ...owner, status: "live" as const },
      { ...owner, status: "reused" as const }, { ...owner, started: "different" }]) {
      assert.equal(formatIsolatedRecovery(db, "diagnostic", evidence),
        'Isolated run diagnostic: state reserved; checkout "/tmp/checkout". Owner not verified gone.');
    }
    assert.match(formatIsolatedRecovery(db, "missing", owner), /record not found; owner not verified/);
    assert.equal(db.prepare("SELECT state FROM isolated_runs WHERE run_id = ?").get("diagnostic")!.state, "reserved");
  } finally { db.close(); }
});

test("recovery eligibility requires verified owner and checkout evidence", () => {
  const db = openDb(":memory:");
  try {
    reserveIsolatedRun(db, { id: "recovery", factory: "t", repo: "/repo" });
    isolatedCheckoutIntent(db, "recovery", "/tmp/checkout");
    const row = db.prepare("SELECT owner_pid, owner_started FROM isolated_run_lifecycle WHERE run_id = ?").get("recovery")!;
    const owner = { pid: row.owner_pid as number, started: row.owner_started as string, status: "gone" as const };
    const checkout = { repo: "/repo", path: "/tmp/checkout", identity: "verified" as const };
    assert.deepEqual(isolatedRecoveryEligibility(db, "recovery", { owner, checkout }),
      { eligible: true, repo: "/repo", checkout: "/tmp/checkout" });
    for (const status of ["live", "reused", "unknown"] as const) {
      assert.deepEqual(isolatedRecoveryEligibility(db, "recovery", { owner: { ...owner, status }, checkout }),
        { eligible: false, reason: `owner ${status}` });
    }
    assert.deepEqual(isolatedRecoveryEligibility(db, "recovery", { owner: { ...owner, started: "different" }, checkout }),
      { eligible: false, reason: "owner identity unverified" });
    for (const invalid of [{ ...checkout, path: "/other" }, { ...checkout, repo: "/other" },
      { ...checkout, identity: "mismatch" as const }]) {
      assert.deepEqual(isolatedRecoveryEligibility(db, "recovery", { owner, checkout: invalid }),
        { eligible: false, reason: "checkout identity unverified" });
    }
    assert.deepEqual(isolatedRecoveryEligibility(db, "recovery", { owner }),
      { eligible: false, reason: "checkout identity unverified" });
    isolatedLaunchState(db, "recovery", "never", "pending");
    assert.deepEqual(isolatedRecoveryEligibility(db, "recovery", { owner, checkout }),
      { eligible: false, reason: "ambiguous pending launch" });
    isolatedLaunchState(db, "recovery", "pending", "exited");
    assert.equal(isolatedRecoveryEligibility(db, "recovery", { owner, checkout }).eligible, true);
    assert.deepEqual(isolatedRecoveryEligibility(db, "missing", { owner, checkout }),
      { eligible: false, reason: "missing lifecycle record" });
  } finally { db.close(); }
});

test("isolated lifecycle records checkout intent and ambiguous launches durably", () => {
  const db = openDb(":memory:");
  try {
    reserveIsolatedRun(db, { id: "lifecycle", factory: "t", repo: "/repo" });
    isolatedCheckoutIntent(db, "lifecycle", "/tmp/checkout");
    isolatedLaunchState(db, "lifecycle", "never", "pending");
    isolatedDiagnostic(db, "lifecycle", "launch may have occurred");
    const row = db.prepare("SELECT * FROM isolated_run_lifecycle WHERE run_id = ?").get("lifecycle")!;
    assert.equal(row.owner_pid, process.pid);
    assert.ok(row.owner_started);
    assert.equal(row.checkout, "/tmp/checkout");
    assert.equal(row.launch_state, "pending");
    assert.equal(row.diagnostic, "launch may have occurred");
    assert.throws(() => isolatedCheckoutIntent(db, "lifecycle", "/other"));
    assert.throws(() => isolatedLaunchState(db, "lifecycle", "never", "pending"));
    isolatedLaunchState(db, "lifecycle", "pending", "exited");
    assert.equal(db.prepare("SELECT launch_state FROM isolated_run_lifecycle WHERE run_id = ?").get("lifecycle")!.launch_state, "exited");
  } finally { db.close(); }
});
import {
  addInput, addTask, addRuntimeWait, claimAttempt, claimTask, clearSetupGroup, createOrder, openDb, queuedCandidates,
  recheckClaim, recheckIsolatedRun, releaseIsolatedRun, reserveIsolatedRun, runningFactories, setAttemptGroup, setTerminal, startIsolatedRun,
} from "../../src/db.ts";

const slow = { key: "k", level: "slow", reason: "slow" } as const;
const hold = { key: "k", level: "hold", reason: "hold" } as const;
const open = { key: "k", level: "open", reason: "open" } as const;
const reservation = { id: "r", factory: "t", repo: "/repo" };

test("reconciliation returns verified abandoned capacity and wakes the ordinary queue", async () => {
  const db = openDb(":memory:");
  try {
    reserveIsolatedRun(db, { ...reservation, allowance: slow });
    isolatedCheckoutIntent(db, "r", "/tmp/checkout");
    isolatedDiagnostic(db, "r", "cleanup still needed");
    const orderId = createOrder(db, { factory: "t", repo: "/repo", slug: "queued", title: "q", goal: "g",
      direct: false, definitionHash: "h" }).orderId;
    addTask(db, orderId, { role: "implementer", brief: "g", checks: [] });
    const eventId = addInput(db, orderId, "go");
    const claim = { orderId, n: 1, eventId, starterPid: 1, attempts: 3, workers: 1,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id: string) => id,
      allowance: { implementer: slow } };
    assert.deepEqual(claimTask(db, claim), { queued: true, why: "slow" });
    let wakes = 0;
    const messages: string[] = [];
    const options = { ownerGone: () => true, report: (message: string) => messages.push(message), wake: async () => {
      wakes++;
      assert.ok("attemptId" in claimTask(db, { ...claim, fromQueue: true }));
      return [];
    } };
    assert.equal(await recoverIsolatedReservations(db, {} as never, options), true);
    assert.equal(await recoverIsolatedReservations(db, {} as never, options), false);
    assert.equal(wakes, 1);
    assert.match(messages[0]!, /Owner verified gone/);
    assert.equal(db.prepare("SELECT diagnostic FROM isolated_run_lifecycle WHERE run_id = 'r'").get()!.diagnostic, "cleanup still needed");
  } finally { db.close(); }
});

test("reconciliation retains live, unverified and pending reservations", async () => {
  const db = openDb(":memory:");
  try {
    for (const id of ["live", "unknown", "pending"]) reserveIsolatedRun(db, { ...reservation, id });
    isolatedLaunchState(db, "pending", "never", "pending");
    db.prepare("UPDATE isolated_run_lifecycle SET owner_started = '' WHERE run_id = 'unknown'").run();
    let wakes = 0;
    assert.equal(await recoverIsolatedReservations(db, {} as never, { ownerGone: () => false, wake: async () => { wakes++; return []; } }), false);
    assert.equal(await recoverIsolatedReservations(db, {} as never, { ownerGone: () => true, wake: async () => { wakes++; return []; } }), true);
    assert.equal(wakes, 1);
    assert.deepEqual(runningFactories(db), ["t", "t"]);
  } finally { db.close(); }
});

test("reconciliation names abandoned pending and result-consumption checkouts", async () => {
  const db = openDb(":memory:");
  const root = mkdtempSync(join(tmpdir(), "churn-abandoned-"));
  try {
    for (const id of ["pending", "consuming"]) {
      mkdirSync(join(root, id));
      reserveIsolatedRun(db, { ...reservation, id });
      isolatedCheckoutIntent(db, id, join(root, id));
      isolatedLaunchState(db, id, "never", "pending");
    }
    isolatedLaunchState(db, "consuming", "pending", "exited");
    releaseIsolatedRun(db, "consuming");
    const reconciled = async () => {
      const messages: string[] = [];
      assert.equal(await recoverIsolatedReservations(db, {} as never, {
        ownerGone: () => true, report: (message) => messages.push(message), wake: async () => [],
      }), false);
      assert.deepEqual(runningFactories(db), ["t"]);
      return messages;
    };
    const messages = await reconciled();
    assert.equal(messages.length, 2);
    assert.ok(messages.some((message) => message.includes(join(root, "pending")) && message.includes("worker exit is unverified")));
    assert.ok(messages.some((message) => message.includes(join(root, "consuming"))));
    for (const id of ["pending", "consuming"]) assert.ok(existsSync(join(root, id)));
    // Once the owner has removed them, only the run that still holds capacity is named.
    for (const id of ["pending", "consuming"]) rmSync(join(root, id), { recursive: true });
    const later = await reconciled();
    assert.equal(later.length, 1);
    assert.match(later[0]!, /worker exit is unverified/);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("an isolated run takes one of the configured workers, whatever holds the others", () => {
  for (const holder of ["ordinary", "isolated"]) {
    const db = openDb(":memory:");
    try {
      if (holder === "isolated") reserveIsolatedRun(db, { ...reservation, allowance: open, workers: 1 });
      else {
        const orderId = createOrder(db, { factory: "other", repo: "/other", slug: "q", title: "q", goal: "g",
          direct: false, definitionHash: "h" }).orderId;
        addTask(db, orderId, { role: "implementer", brief: "g", checks: [] });
        assert.ok("attemptId" in claimTask(db, { orderId, n: 1, eventId: addInput(db, orderId, "go"), starterPid: 1, attempts: 3,
          workers: 1, minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id: string) => id, allowance: { implementer: open } }));
      }
      assert.throws(() => reserveIsolatedRun(db, { ...reservation, id: "next", allowance: open, workers: 1 }), /no free worker capacity/);
      assert.equal(runningFactories(db).length, 1);
      reserveIsolatedRun(db, { ...reservation, id: "next", allowance: open, workers: 2 });
    } finally { db.close(); }
  }
});

test("cancelling one role process waits for its exit and leaves another alone", async () => {
  const controllers = [new AbortController(), new AbortController()];
  const children = controllers.map(() => new EventEmitter() as EventEmitter & { pid: number });
  const signals: string[][] = [[], []];
  const started: (() => void)[] = [];
  const ready = controllers.map((_, i) => new Promise<void>((resolve) => { started[i] = resolve; }));
  const hc = { events: async function* () { yield { type: "snapshot", terminals: [] }; }, get: async () => undefined };
  const runs = controllers.map((controller, i) => {
    children[i]!.pid = 100 + i;
    const record = { argv: ["stub"], harness: "stub", limits: { minutes: 1 } } as AttemptRecord;
    return executeRoleProcess({ record, runId: String(i), runDir: "/run", hc: hc as never, note: () => {}, grouped: () => {},
      claim: async () => true, admit: async () => true, config: {} as UserConfig, env: {}, checkEnv: "{}", cancellation: controller.signal,
      spawnAgent: (() => { process.nextTick(() => { children[i]!.emit("spawn"); started[i]!(); }); return children[i]; }) as unknown as typeof spawn,
      signalForGroup: () => (signal) => { signals[i]!.push(signal); } });
  });
  await Promise.all(ready);
  controllers[0]!.abort();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(signals[0], ["SIGTERM"]);
  assert.deepEqual(signals[1], []);
  children[0]!.emit("exit", null, "SIGTERM");
  assert.equal((await runs[0]!).closed, true);
  children[1]!.emit("exit", 0, null);
  assert.equal((await runs[1]!).closed, false);
  assert.deepEqual(signals[1], ["SIGKILL"]);
});

test("an already cancelled role process does not launch", async () => {
  const controller = new AbortController();
  controller.abort();
  const record = { argv: ["stub"], harness: "stub", limits: { minutes: 1 } } as AttemptRecord;
  const hc = { events: async function* () { yield { type: "snapshot", terminals: [] }; }, get: async () => undefined };
  const ended = await executeRoleProcess({ record, runId: "r", runDir: "/run", hc: hc as never, note: () => {}, grouped: () => {},
    claim: async () => true, admit: async () => true, config: {} as UserConfig, env: {}, checkEnv: "{}", cancellation: controller.signal,
    spawnAgent: (() => { throw new Error("unexpected launch"); }) as unknown as typeof spawn });
  assert.equal(ended.closed, true);
});

test("the isolated runner releases its reservation before consuming and cleans its checkout", async () => {
  const root = mkdtempSync(join(tmpdir(), "churn-runner-test-"));
  const repo = join(root, "repo");
  const paths = statePaths({ CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config"), HC_SESSION: "test" }, "t");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  try {
    execFileSync("git", ["init", "-q", repo]);
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "file"), "pinned");
    git("add", "file");
    git("commit", "-qm", "first");
    const commit = git("rev-parse", "HEAD");
    const role = { name: "worker", kind: "implement", harness: { type: "stub", model: "m" },
      permissions: { access: "read", unlisted: "deny", allow: [], deny: [] }, setupCommands: [], hooks: [],
      secrets: [], limits: { minutes: 1 } } as unknown as Role;
    const factory = { definition: { id: "t", account: "a", foreman: "foreman", roles: { worker: role } },
      config: { accounts: { a: { env: {}, secretEnv: {} } }, secrets: {}, trees: [] }, hash: "hash",
      assertAccount: (dir: string) => { assert.notEqual(dir, repo); assert.ok(existsSync(dir)); } } as unknown as Factory;
    const adapter: AgentAdapter = { harness: "stub", isTrusted: async () => true, direction: async () => undefined,
      prepare: async () => ({ argv: ["stub"], env: {} }) };
    for (const failure of ["none", "launch", "consumer", "cancel"] as const) {
      let checkout = "";
      let consumed = false;
      let closed = false;
      const controller = new AbortController();
      const run = runIsolatedRole({ factory, repo, commit, role, brief: "brief", signal: controller.signal, boundaries: {
        paths: () => paths, adapter: () => adapter,
        hc: () => ({ close: async () => { closed = true; } }) as ReturnType<typeof import("@churn/hc").createHcDriver>,
        admit: async (record) => { assert.equal(record.worktree, checkout); },
        run: async (record, dir, _hc, _note, _group, _setup, _claim, admit) => {
          checkout = record.worktree;
          assert.equal(existsSync(join(dir, "trial-checks.json")), false);
          assert.deepEqual(record.checks, []);
          assert.equal(git("rev-parse", "HEAD"), commit);
          assert.equal(execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), commit);
          assert.equal(await admit!(), true);
          if (failure === "launch") throw new Error("launch failed");
          if (failure === "cancel") controller.abort();
          return { exitCode: 0, signal: null, timedOut: false, worked: true, preTurn: false, closed: false };
        },
        observe: async (record, ended, started) => observeRoleSettlement(record, ended, started, { changed: () => 0 }),
      }, consume: async (_result, scoped) => {
        consumed = true;
        assert.equal(scoped.worktree, checkout);
        assert.ok(existsSync(checkout));
        const db = openDb(paths.db);
        try { assert.equal(db.prepare("SELECT state FROM isolated_runs ORDER BY rowid DESC LIMIT 1").get()!.state, "released"); }
        finally { db.close(); }
        if (failure === "consumer") throw new Error("consumer failed");
        return 42;
      } });
      if (failure === "none") assert.equal(await run, 42);
      else await assert.rejects(run, failure === "cancel" ? /cancelled/ : new RegExp(`${failure} failed`));
      assert.equal(consumed, failure !== "launch" && failure !== "cancel");
      assert.equal(closed, true);
      assert.ok(checkout);
      assert.equal(existsSync(checkout), false);
      const db = openDb(paths.db);
      try { assert.equal(db.prepare("SELECT state FROM isolated_runs ORDER BY rowid DESC LIMIT 1").get()!.state, "released"); }
      finally { db.close(); }
    }
    let request: LaunchRequest | undefined;
    const spec = (name: string) => ({ run: name, timeoutMinutes: 1, required: true });
    await runIsolatedRole({ factory: { ...factory,
      definition: { ...factory.definition, layeredChecks: { enabled: true } } } as Factory, repo, commit, role, brief: "brief",
      checks: { typecheck: spec("t"), unit: { ...spec("u"), runFiles: { files: "*.t", run: "u" } }, rules: spec("r") },
      boundaries: {
        paths: () => paths,
        adapter: () => ({ ...adapter, prepare: async (asked: LaunchRequest) => { request = asked; return { argv: ["stub"], env: {} }; } }),
        hc: () => ({ close: async () => {} }) as ReturnType<typeof import("@churn/hc").createHcDriver>,
        admit: async () => {},
        run: async (record, dir) => {
          const path = join(dir, "trial-checks.json");
          const context = JSON.parse(readFileSync(path, "utf8"));
          assert.equal(statSync(path).mode & 0o777, 0o600);
          assert.deepEqual(context.checks.map((check: { name: string }) => check.name), ["typecheck", "unit"]);
          assert.deepEqual(record.checks, context.checks);
          assert.deepEqual([context.names, context.worktree, context.base, context.factory], [["unit"], record.worktree, commit, "t"]);
          assert.ok(existsSync(paths.churn));
          return { exitCode: 0, signal: null, timedOut: false, worked: true, preTurn: false, closed: false };
        },
        observe: async (record, ended, started) => observeRoleSettlement(record, ended, started, { changed: () => 0 }),
      }, consume: async () => {} });
    assert.deepEqual([request?.namesFilesOf, request?.isolatedChecks], [["unit"], true]);
    const full = { ...factory, definition: { ...factory.definition, limits: { workers: 0, attempts: 1 } } };
    await assert.rejects(runIsolatedRole({ factory: full, repo, commit, role, brief: "brief",
      boundaries: { paths: () => paths, adapter: () => adapter }, consume: async () => {} }), /no free worker capacity/);
    const db = openDb(paths.db);
    try {
      const messages: string[] = [];
      await recoverIsolatedReservations(db, paths, { ownerGone: () => true, report: (message) => messages.push(message) });
      assert.deepEqual(messages, []);
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the isolated worker releases capacity before consuming, including failures", async () => {
  for (const failure of ["none", "launch", "consumer"] as const) {
    const calls: string[] = [];
    const result = consumeReleased(async () => {
      calls.push("launch");
      if (failure === "launch") throw new Error("launch failed");
      return "settled";
    }, async () => { calls.push("release"); }, async (settled) => {
      calls.push(`consumer:${settled}`);
      if (failure === "consumer") throw new Error("consumer failed");
      return 42;
    });
    if (failure === "none") assert.equal(await result, 42);
    else await assert.rejects(result, new RegExp(`${failure} failed`));
    assert.deepEqual(calls, failure === "launch" ? ["launch", "release"] : ["launch", "release", "consumer:settled"]);
  }
});

test("isolated checkouts pin a commit and clean up after success and failure", async () => {
  const repo = mkdtempSync(join(tmpdir(), "churn-checkout-test-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "file"), "first");
    git("add", "file");
    git("commit", "-qm", "first");
    const commit = git("rev-parse", "HEAD");
    writeFileSync(join(repo, "file"), "second");
    git("commit", "-qam", "second");
    const head = git("rev-parse", "HEAD");
    const refs = git("show-ref");
    const paths: string[] = [];
    const ids: string[] = [];
    for (const fail of [false, true]) {
      const run = withIsolatedCheckout(repo, commit, async ({ id, worktree }) => {
        paths.push(worktree); ids.push(id);
        assert.equal(execFileSync("git", ["-C", worktree, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), commit);
        assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
        writeFileSync(join(worktree, "file"), "isolated");
        if (fail) throw new Error("consumer failed");
        return 42;
      });
      if (fail) await assert.rejects(run, /consumer failed/);
      else assert.equal(await run, 42);
      assert.equal(existsSync(paths.at(-1)!), false);
    }
    assert.notEqual(ids[0], ids[1]);
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal(git("show-ref"), refs);
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(git("worktree", "list", "--porcelain").split("worktree ").length, 2);
    await assert.rejects(withIsolatedCheckout(repo, commit.slice(0, 8), async () => {}), /full commit/);
    let locked = "";
    try {
      await assert.rejects(withIsolatedCheckout(repo, commit, async ({ worktree }) => {
        locked = worktree;
        git("worktree", "lock", worktree);
        throw new Error("consumer failed");
      }), (error: AggregateError) => {
        assert.ok(error instanceof AggregateError);
        assert.match(String(error.errors[0]), /consumer failed/);
        assert.equal(error.errors.length, 2);
        return true;
      });
    } finally {
      if (locked) {
        git("worktree", "unlock", locked);
        git("worktree", "remove", "--force", locked);
        rmSync(join(locked, ".."), { recursive: true, force: true });
      }
    }
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("isolated actions use their checkout and role rules without order actions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "churn-actions-"));
  try {
    const rules = { access: "write", worktree: dir, protected: [], allow: [], deny: ["apply_patch(blocked)"],
      actions: { check: "any", rm: true }, isolatedRun: { id: "isolated", worktree: dir } };
    const replies: any[] = [];
    const server = serve({ read: (name) => { assert.equal(name, "codex-rules.json"); return rules; },
      launch: () => { throw new Error("order action launched"); }, observe: () => undefined,
      answer: (reply) => replies.push(reply), now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout });
    const call = (id: number, name: string, args: object) => server.receive(JSON.stringify({ id, method: "tools/call", params: { name, arguments: args } }));
    server.receive(JSON.stringify({ id: 1, method: "tools/list" }));
    assert.deepEqual(replies.pop().result.tools.map((tool: { name: string }) => tool.name), ["churn_rm"]);
    call(2, "churn_check", {});
    assert.equal(replies.pop().result.isError, true);
    call(3, "churn_rm", { path: "../outside" });
    assert.equal(replies.pop().result.isError, true);
    call(4, "churn_rm", { path: "blocked" });
    assert.equal(replies.pop().result.isError, true);
    writeFileSync(join(dir, "allowed"), "x");
    call(5, "churn_rm", { path: "allowed" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(replies.pop().result.isError, false);
    assert.equal(existsSync(join(dir, "allowed")), false);
    server.disconnect();
    const launched: string[][] = [];
    const children: EventEmitter[] = [];
    const checking = serve({
      read: () => ({ ...rules, actions: { check: ["unit"], rm: true }, isolatedRun: { ...rules.isolatedRun, checks: true } }),
      launch: (args) => {
        launched.push(args);
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
        children.push(child);
        return child as unknown as ReturnType<typeof spawn>;
      },
      observe: () => undefined, answer: (reply) => replies.push(reply), now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout,
    });
    const ask = (id: number, name: string, args: object) =>
      checking.receive(JSON.stringify({ id, method: "tools/call", params: { name, arguments: args } }));
    checking.receive(JSON.stringify({ id: 8, method: "tools/list" }));
    assert.deepEqual(replies.pop().result.tools.map((tool: { name: string }) => tool.name), ["churn_check", "churn_rm"]);
    ask(9, "churn_check", { check: "unit", files: ["a.ts"] });
    assert.deepEqual(launched, [["check", "unit", "a.ts"]]);
    children[0]!.emit("close", 0);
    assert.equal(replies.pop().result.isError, false);
    ask(10, "churn_check", { check: "typecheck" });
    assert.match(replies.pop().result.content[0].text, /may not name the check typecheck/);
    writeFileSync(join(dir, "allowed"), "x");
    ask(11, "churn_rm", { path: "allowed" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(replies.pop().result.isError, false);
    assert.equal(existsSync(join(dir, "allowed")), false);
    assert.equal(launched.length, 1);
    checking.disconnect();
    const readonly = serve({ read: () => ({ ...rules, access: "read" }), launch: () => { throw new Error(); },
      observe: () => undefined, answer: (reply) => replies.push(reply), now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout });
    readonly.receive(JSON.stringify({ id: 6, method: "tools/list" }));
    assert.deepEqual(replies.pop().result.tools, []);
    readonly.disconnect();
    const ordinary = serve({ read: () => ({ ...rules, isolatedRun: undefined }), launch: () => { throw new Error(); },
      observe: () => undefined, answer: (reply) => replies.push(reply), now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout });
    ordinary.receive(JSON.stringify({ id: 7, method: "tools/list" }));
    assert.deepEqual(replies.pop().result.tools.map((tool: { name: string }) => tool.name), ["churn_check", "churn_rm"]);
    ordinary.disconnect();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("settlement observations preserve transcript usage and invoke the allowance callback", async () => {
  const calls: string[] = [];
  const direction = { lastMessage: "COMMIT: fix(test): observe\nOUTCOME: done", recentTools: [], denied: [],
    tokens: { input: 12 }, usageSource: "transcript" };
  const record = { harness: "stub", transcriptPath: "/transcript", transcriptOffset: 42, worktree: "/checkout",
    base: "base", limits: { minutes: 1, diffLines: 2 } } as AttemptRecord;
  const ended = { exitCode: 0, signal: null, timedOut: false, worked: true, preTurn: false, closed: false };
  const observation = await observeRoleSettlement(record, ended, "start", {
    read: (() => ({ settlement: async (path: string, offset: number) => {
      calls.push(`transcript:${path}:${offset}`); return direction;
    } })) as unknown as typeof import("../../src/worker-adapter.ts").transcriptReader,
    observeAllowance: async () => { calls.push("allowance"); },
    changed: (worktree, base) => { calls.push(`diff:${worktree}:${base}`); return 3; },
  });
  assert.deepEqual(calls, ["transcript:/transcript:42", "allowance", "diff:/checkout:base"]);
  assert.equal(observation.direction, direction);
  assert.equal(observation.result, "over_diff");
  assert.equal(observation.summary.changedLines, 3);
  assert.equal(observation.commit, "fix(test): observe");
});

test("an isolated settlement without a transcript reports an unstarted worker", async () => {
  const record = { worktree: "/checkout", base: "base", limits: { minutes: 1 } } as AttemptRecord;
  const observation = await observeRoleSettlement(record,
    { exitCode: 1, signal: null, timedOut: false, worked: false, preTurn: true, closed: false }, "start",
    { changed: () => 0 });
  assert.equal(observation.result, "not_started");
  assert.match(observation.notStarted!, /before it began a turn/);
  assert.equal(observation.direction, undefined);
});

test("fresh launches use caller identities and late announcements bind without an attempt record", async () => {
  const requests: LaunchRequest[] = [];
  const adapter: AgentAdapter = { harness: "stub", isTrusted: async () => true, direction: async () => undefined,
    prepare: async (request) => { requests.push(request); return { argv: ["stub"], env: {} }; } };
  const trusted = { adapter, role: {} as Role, account: { env: {}, secretEnv: {} } };
  const factory = { assertAccount: () => {} } as unknown as Factory;
  const request = { repo: "/repo", worktree: "/checkout", runDir: "/run", briefPath: "/brief",
    message: "start" as const, churnPath: "/churn" };
  for (const n of [1, 2]) {
    const result = await prepareFreshRoleLaunch(factory, trusted, request, () => ({ runId: `run-${n}`, sessionId: `session-${n}` }));
    assert.equal(result.sessionId, `session-${n}`);
  }
  assert.deepEqual(requests.map(({ runId, sessionId }) => [runId, sessionId]), [["run-1", "session-1"], ["run-2", "session-2"]]);

  const lateAdapter = { ...adapter, announcedSession: (line: string) => line === "ready"
    ? { sessionId: "announced", transcriptPath: "/transcript" } : undefined };
  const fresh = await prepareFreshRoleLaunch(factory, { ...trusted, adapter: lateAdapter }, request,
    () => ({ runId: "late", sessionId: "unused" }));
  assert.equal(fresh.sessionId, undefined);
  const sessions: string[] = [];
  const late = lateSessionBinding(lateAdapter, async (session) => { sessions.push(session.sessionId); });
  assert.equal(late.announced("other", {}), undefined);
  assert.equal(lateSessionBinding({ ...lateAdapter, announcedSession: () => ({ sessionId: "x", transcriptPath: "relative" }) },
    async () => {}).announced("ready", {}), undefined);
  const child = new EventEmitter() as EventEmitter & { pid: number; stdout: PassThrough };
  child.pid = 123;
  child.stdout = new PassThrough();
  const spawnAgent = (() => {
    process.nextTick(() => { child.emit("spawn"); child.stdout.end("ready\n"); setImmediate(() => child.emit("exit", 0, null)); });
    return child;
  }) as unknown as typeof spawn;
  const record = { id: "unrelated", argv: ["stub"], harness: "stub", limits: { minutes: 1 } } as AttemptRecord;
  const hc = { events: async function* () { yield { type: "snapshot", terminals: [] }; }, get: async () => undefined };
  const ended = await executeRoleProcess({ record, runId: "late", runDir: "/run", hc: hc as never, note: () => {},
    grouped: () => {}, claim: async () => true, admit: async () => true, late, config: {} as UserConfig, env: {}, checkEnv: "{}", spawnAgent,
    signalForGroup: () => () => {} });
  assert.deepEqual(sessions, ["announced"]);
  assert.equal(ended.unannounced, undefined);
  assert.equal(record.sessionId, undefined);
});

test("role process executes a claimed launch and enforces its time limit", async () => {
  for (const timeout of [false, true]) {
    const child = new EventEmitter() as EventEmitter & { pid: number };
    child.pid = 123;
    const signals: string[] = [];
    const groups: number[] = [];
    let launches = 0;
    const spawnAgent = ((_program: string, _args: readonly string[], options: { detached: boolean }) => {
      launches++;
      assert.equal(options.detached, true);
      process.nextTick(() => {
        child.emit("spawn");
        if (!timeout) setImmediate(() => child.emit("exit", 0, null));
      });
      return child;
    }) as unknown as typeof spawn;
    const record = { id: "r", argv: ["stub"], harness: "stub", limits: { minutes: timeout ? 0.0001 : 1 } } as unknown as AttemptRecord;
    const hc = { events: async function* () { yield { type: "snapshot", terminals: [] }; }, get: async () => undefined };
    const ended = await executeRoleProcess({ record, runId: "r", runDir: "/run", hc: hc as never, note: () => {},
      grouped: (group) => groups.push(group), claim: async () => true, admit: async () => true, config: {} as UserConfig, env: {}, checkEnv: "{}",
      spawnAgent, signalForGroup: () => (signal) => {
        signals.push(signal);
        if (signal === "SIGTERM") setImmediate(() => child.emit("exit", null, signal));
      } });
    assert.equal(launches, 1);
    assert.deepEqual(groups, [123]);
    assert.equal(ended.timedOut, timeout);
    assert.equal(ended.exitCode, timeout ? null : 0);
    assert.deepEqual(signals, timeout ? ["SIGTERM", "SIGKILL"] : ["SIGKILL"]);
  }
});

test("final ordinary and isolated admission refusals prevent spawning", async () => {
  for (const isolated of [false, true]) {
    const db = openDb(":memory:");
    try {
      let admit: () => Promise<boolean>;
      if (isolated) {
        reserveIsolatedRun(db, { ...reservation, allowance: open });
        admit = async () => startIsolatedRun(db, "r", hold) === undefined;
      } else {
        const orderId = createOrder(db, { factory: "t", repo: "/repo", slug: "q", title: "q", goal: "g",
          direct: false, definitionHash: "h" }).orderId;
        addTask(db, orderId, { role: "implementer", brief: "g", checks: [] });
        const eventId = addInput(db, orderId, "go");
        const claimed = claimTask(db, { orderId, n: 1, eventId, starterPid: 1, attempts: 3, workers: 1,
          minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id: string) => id,
          allowance: { implementer: open } });
        assert.ok("attemptId" in claimed);
        setTerminal(db, claimed.attemptId, "terminal");
        admit = async () => {
          assert.equal(recheckClaim(db, claimed.attemptId, hold, "terminal"), "hold");
          const attempt = db.prepare("SELECT result, event_id, summary FROM attempts WHERE attempt_id = ?").get(claimed.attemptId)!;
          assert.equal(attempt.result, "not_started");
          assert.equal(attempt.event_id, null);
          assert.equal(attempt.summary, "hold");
          assert.equal(db.prepare("SELECT state FROM tasks WHERE order_id = ?").get(orderId)!.state, "waiting");
          assert.equal(db.prepare("SELECT event_id FROM queued_starts WHERE order_id = ?").get(orderId)!.event_id, eventId);
          return false;
        };
      }
      let launches = 0;
      const spawnAgent = (() => { launches++; throw new Error("unexpected spawn"); }) as unknown as typeof spawn;
      const record = { id: "r", argv: ["stub"], harness: "stub", limits: { minutes: 1 } } as AttemptRecord;
      const hc = { events: async function* () { yield { type: "snapshot", terminals: [] }; }, get: async () => undefined };
      const ended = await executeRoleProcess({ record, runId: "r", runDir: "/run", hc: hc as never, note: () => {},
        grouped: () => {}, claim: async () => true, admit, config: {} as UserConfig, env: {}, checkEnv: "{}", spawnAgent });
      assert.equal(launches, 0);
      assert.equal(ended.admissionRefused, true);
      assert.equal(ended.duplicate, undefined);
    } finally { db.close(); }
  }
});

test("completed setup releases its group before a final refusal returns the attempt to the queue", async () => {
  const db = openDb(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "churn-setup-"));
  try {
    const orderId = createOrder(db, { factory: "t", repo: "/repo", slug: "setup", title: "q", goal: "g",
      direct: false, definitionHash: "h" }).orderId;
    addTask(db, orderId, { role: "implementer", brief: "g", checks: [] });
    const eventId = addInput(db, orderId, "go");
    const claimed = claimTask(db, { orderId, n: 1, eventId, starterPid: 1, attempts: 3, workers: 1,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id: string) => id });
    assert.ok("attemptId" in claimed);
    setTerminal(db, claimed.attemptId, "terminal");
    let launches = 0;
    const record = { argv: [process.execPath], harness: "codex", worktree: dir, setup: ["setup"], account: "a",
      secrets: [], limits: { minutes: 1 } } as unknown as AttemptRecord;
    const hc = { events: async function* () { yield { type: "snapshot", terminals: [] }; }, get: async () => undefined };
    const ended = await executeRoleProcess({ record, runId: "r", runDir: dir, hc: hc as never, note: () => {},
      grouped: (group) => setAttemptGroup(db, claimed.attemptId, group),
      setupFinished: (group) => clearSetupGroup(db, claimed.attemptId, "terminal", group),
      claim: async () => true, admit: async () => recheckClaim(db, claimed.attemptId, hold, "terminal") === undefined,
      config: { accounts: { a: { secretEnv: {} } } } as unknown as UserConfig, env: {}, checkEnv: "{}",
      confirmHook: async () => {}, runSetup: (async (_command, _dir, _log, _env, options) => {
        options!.onStart!(123);
        assert.equal(db.prepare("SELECT group_pid FROM attempts WHERE attempt_id = ?").get(claimed.attemptId)!.group_pid, 123);
        clearSetupGroup(db, claimed.attemptId, "other", 123);
        clearSetupGroup(db, claimed.attemptId, "terminal", 124);
        assert.equal(db.prepare("SELECT group_pid FROM attempts WHERE attempt_id = ?").get(claimed.attemptId)!.group_pid, 123);
        return { passed: true };
      }) as typeof import("../../src/checks.ts").runCheck,
      spawnAgent: (() => { launches++; throw new Error("unexpected spawn"); }) as unknown as typeof spawn });
    assert.equal(ended.admissionRefused, true);
    assert.equal(launches, 0);
    const attempt = db.prepare("SELECT result, event_id, summary, group_pid FROM attempts WHERE attempt_id = ?").get(claimed.attemptId)!;
    assert.deepEqual({ ...attempt }, { result: "not_started", event_id: null, summary: "hold", group_pid: null });
    assert.equal(db.prepare("SELECT state FROM tasks WHERE order_id = ?").get(orderId)!.state, "waiting");
    assert.equal(db.prepare("SELECT event_id FROM queued_starts WHERE order_id = ?").get(orderId)!.event_id, eventId);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("isolated and ordinary starts contend and release returns queue capacity", () => {
  const db = openDb(":memory:");
  try {
    reserveIsolatedRun(db, { ...reservation, allowance: slow });
    assert.equal(recheckIsolatedRun(db, "r", slow), undefined);
    assert.equal(recheckIsolatedRun(db, "r", hold), "hold");
    assert.throws(() => claimAttempt(db, { factory: "t", repo: "/repo", slug: "direct", title: "d", goal: "g",
      definitionHash: "h", role: "implementer", checks: [], minutes: 1, lastRunDir: 0, runDir: (id) => id,
      allowance: slow }), /slow/);
    const orderId = createOrder(db, { factory: "t", repo: "/repo", slug: "queued", title: "q", goal: "g",
      direct: false, definitionHash: "h" }).orderId;
    addTask(db, orderId, { role: "implementer", brief: "g", checks: [] });
    const eventId = addInput(db, orderId, "go");
    const claim = { orderId, n: 1, eventId, starterPid: 1, attempts: 3, workers: 1,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id: string) => id,
      allowance: { implementer: slow } };
    assert.deepEqual(claimTask(db, claim), { queued: true, why: "slow" });
    assert.equal(queuedCandidates(db).length, 1);
    assert.deepEqual(runningFactories(db), ["t"]);
    assert.equal(releaseIsolatedRun(db, "r"), true);
    assert.equal(releaseIsolatedRun(db, "r"), false);
    assert.deepEqual(runningFactories(db), []);
    assert.ok("attemptId" in claimTask(db, { ...claim, fromQueue: true }));
    assert.throws(() => reserveIsolatedRun(db, { ...reservation, id: "other", allowance: slow }), /slow/);
    reserveIsolatedRun(db, { ...reservation, id: "other", allowance: open });
    assert.equal(recheckIsolatedRun(db, "other", slow), "slow");
  } finally { db.close(); }
});

test("final refusal leaves attempts with another owner or a process group untouched", () => {
  for (const changed of ["owner", "group"]) {
    const db = openDb(":memory:");
    try {
      const orderId = createOrder(db, { factory: "t", repo: "/repo", slug: "q", title: "q", goal: "g",
        direct: false, definitionHash: "h" }).orderId;
      addTask(db, orderId, { role: "implementer", brief: "g", checks: [] });
      const eventId = addInput(db, orderId, "go");
      const claimed = claimTask(db, { orderId, n: 1, eventId, starterPid: 1, attempts: 3, workers: 1,
        minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id: string) => id });
      assert.ok("attemptId" in claimed);
      setTerminal(db, claimed.attemptId, changed === "owner" ? "other" : "terminal");
      if (changed === "group") db.prepare("UPDATE attempts SET group_pid = 123 WHERE attempt_id = ?").run(claimed.attemptId);
      assert.equal(recheckClaim(db, claimed.attemptId, hold, "terminal"), "hold");
      const attempt = db.prepare("SELECT result, event_id FROM attempts WHERE attempt_id = ?").get(claimed.attemptId)!;
      assert.equal(attempt.result, "running");
      assert.equal(attempt.event_id, eventId);
      assert.equal(db.prepare("SELECT 1 FROM queued_starts WHERE order_id = ?").get(orderId), undefined);
    } finally { db.close(); }
  }
});

test("rechecks see other reservations, holds and runtime waits", () => {
  const db = openDb(":memory:");
  try {
    reserveIsolatedRun(db, { ...reservation, allowance: slow });
    reserveIsolatedRun(db, { ...reservation, id: "other", allowance: open });
    assert.equal(recheckIsolatedRun(db, "r", slow), "slow");
    releaseIsolatedRun(db, "other");
    assert.equal(startIsolatedRun(db, "r", hold), "hold");
    createOrder(db, { factory: "t", repo: "/repo", slug: "o", title: "o", goal: "g", direct: false, definitionHash: "h" });
    addRuntimeWait(db, { repo: "/repo", orderId: "t/o", target: "main", commit: "c", reason: "update" });
    assert.ok(recheckIsolatedRun(db, "r", open));
    assert.throws(() => reserveIsolatedRun(db, { ...reservation, id: "third", allowance: open }));
  } finally { db.close(); }
});

test("trusted launch preparation uses the effective role and admits the actual checkout", async () => {
  const role = { name: "worker", kind: "implement", harness: { type: "stub", model: "m" },
    permissions: { access: "read", unlisted: "deny", allow: ["Read"], deny: ["Write"] },
    setupCommands: ["setup"], hooks: [{ format: "claude-code", path: "hooks", events: {} }] } as Role;
  const account = { env: {}, secretEnv: {} };
  const config = { accounts: { a: account }, secrets: {}, trees: [] } as unknown as UserConfig;
  const definition = { account: "a", foreman: "foreman", roles: { worker: { ...role,
    permissions: { ...role.permissions, access: "write" } } } } as unknown as FactoryDefinition;
  const admitted: string[] = [];
  const factory = { definition, config, assertAccount: (dir: string) => {
    admitted.push(dir);
    if (dir === "/denied") throw new Error("account refused");
  } } as Factory;
  let received: LaunchRequest | undefined;
  const adapter: AgentAdapter = { harness: "stub", isTrusted: async () => true, direction: async () => undefined,
    prepare: async (request) => { received = request; return { argv: ["stub"], env: {} }; } };
  const trusted = await trustedAdapter(factory, "worker", "/repo", () => adapter, role);
  const request = { runId: "r", repo: "/repo", worktree: "/checkout", runDir: "/run", briefPath: "/brief",
    message: "start" as const, churnPath: "/churn" };
  await prepareRoleLaunch(factory, trusted, request, "session");
  assert.deepEqual(admitted, ["/checkout"]);
  assert.equal(received?.role, role);
  assert.deepEqual(received?.role.permissions, role.permissions);
  assert.deepEqual(received?.role.setupCommands, role.setupCommands);
  assert.deepEqual(received?.role.hooks, role.hooks);
  assert.equal(received?.account, account);
  await assert.rejects(prepareRoleLaunch(factory, trusted, { ...request, worktree: "/denied" }, "session"), /account refused/);
  await assert.rejects(prepareRoleLaunch(factory, trusted, request), /session is required/);
});

test("trusted launch refuses untrusted repositories and invalid provider routes", async () => {
  const role = { name: "worker", kind: "implement", harness: { type: "claude-code", model: "m" } } as Role;
  const config = { accounts: { a: { env: {}, secretEnv: {} } }, secrets: {}, trees: [] } as unknown as UserConfig;
  const factory = { definition: { account: "a", foreman: "foreman", roles: { worker: role } }, config } as unknown as Factory;
  const adapter: AgentAdapter = { harness: "claude-code", isTrusted: async () => false, direction: async () => undefined,
    prepare: async () => ({ argv: [], env: {} }) };
  await assert.rejects(trustedAdapter(factory, "worker", "/repo", () => adapter), /not trusted/);
  await assert.rejects(trustedAdapter({ ...factory, config: { ...config, side: "work" } }, "worker", "/repo", () => adapter),
    /no model gateway/);
  await assert.rejects(trustedAdapter(factory, "worker", "/repo", () => adapter, { ...role, name: "other" }), /does not match/);
});
