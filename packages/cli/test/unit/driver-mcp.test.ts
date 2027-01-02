import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FactoryDefinition } from "@churn/contracts";
import { createDriverMcpHandler, enterDriverMcp, guardedDriverMcpHandler, driverComparison, driverDiff, driverFloorDigest, driverGitEnv, driverMcpProject, driverOrder, driverOrderOwnership, driverOrderPath, driverRequest, patchStatus, readDriverFloor, readDriverOrder, readDriverRequest } from "../../src/driver-mcp.ts";
import { leave, share, withSwitch } from "../../src/release-guard.ts";
import { releasesDir, writeSelection, type Selection } from "../../src/release-state.ts";
import { createOrder, createRequest, finishRequest, grantById, insertGrant, openDb, readSnapshot, type Db, type RequestRow } from "../../src/db.ts";
import { driverFloor } from "../../src/driver-floor.ts";
import { delegatedReport, driverGrantReport } from "../../src/delegated-report.ts";
import { driverAuthority, issueDriverGrant } from "../../src/driver-grant.ts";
import { driverArguments } from "../../src/driver.ts";

test("driver MCP guards each relay and releases its startup guard", async () => {
  const top = mkdtempSync(join(tmpdir(), "driver-mcp-guard-"));
  const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  process.env.CHURN_STATE_DIR = top;
  process.env.CHURN_CONFIG_DIR = join(top, "config");
  process.env.HC_SESSION = "test-driver-mcp";
  mkdirSync(releasesDir(top), { recursive: true });
  const release = (id: string) => ({ id, commit: "same", takenAt: "now", schema: [] });
  const selection: Selection = { version: 1, source: top, current: release("one"), previous: null, backup: null };
  const project = { repo: top } as Parameters<typeof createDriverMcpHandler>[0];
  let calls = 0;
  let refuse = false;
  let unblock: (() => void) | undefined;
  let started: (() => void) | undefined;
  const held = async () => {
    calls++;
    started?.();
    if (unblock) await new Promise<void>((resolve) => { unblock = resolve; });
    if (refuse) throw new Error("refused");
    return "ok";
  };
  const implementations = { floor: () => ({ ok: true }), relay: held, guide: held, feedback: held };
  const guarded = ["relay", "guide", "feedback"];
  const args: Record<string, object> = { relay: { operation: "release", key: "k", id: "i", revision: "r" }, feedback: { text: "WISH: x" } };
  const call = async (handle: Awaited<ReturnType<typeof guardedDriverMcpHandler>>, name: string) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args[name] ?? {} },
  })))!).result;
  const exclusive = () => {
    const db = new DatabaseSync(join(releasesDir(top), "guard.lock"), { timeout: 0 });
    try { db.exec("BEGIN EXCLUSIVE"); } finally { db.close(); }
  };
  try {
    await writeSelection(top, selection);
    share(top);
    const handle = await guardedDriverMcpHandler(top, top, implementations, async () => {
      assert.throws(exclusive);
      return project;
    });
    exclusive();
    await withSwitch(top, () => {});
    for (const name of guarded) {
      const entered = new Promise<void>((resolve) => { started = resolve; });
      unblock = () => {};
      const pending = call(handle, name);
      await entered;
      assert.throws(exclusive);
      unblock!();
      assert.equal((await pending).isError, undefined);
      exclusive();
      unblock = undefined;
      refuse = true;
      assert.equal((await call(handle, name)).isError, true);
      exclusive();
      refuse = false;
    }
    await writeSelection(top, { ...selection, current: release("two") });
    for (const name of guarded) {
      const changed = await call(handle, name);
      assert.equal(changed.isError, true);
      assert.match(changed.content[0].text, /start a new.*session/i);
      exclusive();
    }
    assert.equal(calls, 6);
    assert.equal((await call(handle, "floor")).isError, undefined);
    await writeSelection(top, { ...selection, restoring: { saved: "backup", databases: [] } });
    for (const name of [...guarded, "floor"]) {
      assert.match((await call(handle, name)).content[0].text, /rollback has not finished/);
      exclusive();
    }
    rmSync(join(releasesDir(top), "current.json"));
    share(top);
    const checkout = await guardedDriverMcpHandler(top, top, implementations, async () => project);
    await writeSelection(top, selection);
    for (const name of guarded) {
      assert.match((await call(checkout, name)).content[0].text, /start a new.*session/i);
      exclusive();
    }
    assert.equal(calls, 6);
  } finally {
    leave();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(top, { recursive: true, force: true });
  }
});

test("driver MCP initializes a guard for options before the command on fresh state", async () => {
  const top = mkdtempSync(join(tmpdir(), "driver-mcp-fresh-"));
  const exclusive = () => {
    const db = new DatabaseSync(join(releasesDir(top), "guard.lock"), { timeout: 0 });
    try { db.exec("BEGIN EXCLUSIVE"); } finally { db.close(); }
  };
  try {
    enterDriverMcp(top, ["--repo", top, "driver-mcp"]);
    assert.throws(exclusive);
    await guardedDriverMcpHandler(top, top, {}, async () => {
      assert.throws(exclusive);
      return { repo: top } as Parameters<typeof createDriverMcpHandler>[0];
    });
    exclusive();
  } finally {
    leave();
    rmSync(top, { recursive: true, force: true });
  }
});

test("update preview with driver-mcp as a commit does not initialize releases", () => {
  const top = mkdtempSync(join(tmpdir(), "driver-mcp-preview-"));
  try {
    enterDriverMcp(top, ["update", "--preview", "--commit", "driver-mcp"]);
    assert.equal(existsSync(releasesDir(top)), false);
  } finally {
    leave();
    rmSync(top, { recursive: true, force: true });
  }
});

test("MCP disables lazy fetch before project admission and keeps it disabled after a refusal", async () => {
  const env: NodeJS.ProcessEnv = { GIT_NO_LAZY_FETCH: "0" };
  const resolve = async () => {
    assert.equal(env.GIT_NO_LAZY_FETCH, "1");
    throw new Error("missing factory object");
  };
  await assert.rejects(driverMcpProject("/project", resolve, env), /missing factory object/);
  assert.equal(env.GIT_NO_LAZY_FETCH, "1");
});

test("floor reads only bound snapshots and checks pending patches without a writing backend", async () => {
  const root = mkdtempSync(join(tmpdir(), "driver-floor-read-"));
  const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  process.env.CHURN_STATE_DIR = join(root, "state");
  process.env.CHURN_CONFIG_DIR = join(root, "config");
  process.env.HC_SESSION = "floor-test";
  try {
    const path = join(root, "state.sqlite");
    const foreignPath = join(root, "foreign.sqlite");
    const db = openDb(path);
    const id = createOrder(db, { factory: "t", repo: root, slug: "patch", title: "patch", goal: "g", direct: true, definitionHash: "h" }).orderId;
    db.prepare("UPDATE orders SET state = 'merged' WHERE order_id = ?").run(id);
    db.prepare("INSERT INTO home_patches (order_id, base_commit, patch_path, ready_at) VALUES (?, ?, ?, ?)").run(id, "base", "patch", "now");
    const waiting = createOrder(db, { factory: "t", repo: root, slug: "waiting", title: "waiting", goal: "g", direct: true, definitionHash: "h" }).orderId;
    db.prepare("UPDATE orders SET state = 'blocked', updated_at = 'then', reason = ?, owner_action = ? WHERE order_id = ?")
      .run("needs reply", JSON.stringify({ action: { kind: "reply" }, next: "reply" }), waiting);
    const running = createOrder(db, { factory: "t", repo: root, slug: "running", title: "running", goal: "g", direct: true, definitionHash: "h" }).orderId;
    db.prepare("INSERT INTO tasks (task_id, order_id, n, role, brief, state, checks, created_at, updated_at) VALUES (?, ?, 1, 'worker', '', 'running', '[]', 'now', 'now')").run("task", running);
    const asked = createRequest(db, { repo: root, text: "question" });
    const drafted = createRequest(db, { repo: root, text: "draft" });
    const outside = createOrder(db, { factory: "t", repo: tmpdir(), slug: "outside", title: "outside", goal: "g", direct: true, definitionHash: "h" }).orderId;
    db.prepare("UPDATE orders SET state = 'blocked', reason = 'outside', owner_action = ? WHERE order_id = ?")
      .run(JSON.stringify({ action: { kind: "reply" }, next: "reply" }), outside);
    createRequest(db, { repo: tmpdir(), text: "outside" });
    for (const request of [asked, drafted]) db.prepare("UPDATE requests SET state = 'running' WHERE request_id = ?").run(request);
    finishRequest(db, asked, { kind: "questions", questions: [{ question: "Which?", kind: "behavior" }] } as never);
    finishRequest(db, drafted, { kind: "order", order: { title: "Draft", assumptions: ["one"], lane: "docs", lane_reason: "reason" } } as never);
    db.close();
    const foreign = openDb(foreignPath);
    const hidden = createOrder(foreign, { factory: "t", repo: root, slug: "hidden", title: "hidden", goal: "g", direct: true, definitionHash: "h" }).orderId;
    foreign.prepare("UPDATE orders SET state = 'blocked', reason = 'hidden', owner_action = ? WHERE order_id = ?")
      .run(JSON.stringify({ action: { kind: "reply" }, next: "reply" }), hidden);
    createRequest(foreign, { repo: root, text: "hidden" });
    foreign.close();
    const project = { repo: realpathSync(root), id: "t", home: { path: root, commit: "base" } } as Parameters<typeof readDriverFloor>[0];
    const dirs = [{ db: path }, { db: foreignPath }] as Parameters<typeof readDriverFloor>[1];
    let checked = 0;
    const floor = readDriverFloor(project, dirs, (home, order, base) => {
      checked++;
      assert.deepEqual([home.commit, order, base], ["base", id, "base"]);
      return patchStatus(home, order, base, () => "commit\n\0");
    }, new Set([path]));
    assert.equal(checked, 1);
    assert.equal(floor.homePatches.length, 1);
    assert.equal((floor.homePatches[0] as { status: string }).status, "unverified");
    for (const [log, expected] of [["", "pending"], [`commit\n${id}\n\0`, "applied"]] as const) {
      const patches = readDriverFloor(project, dirs, (home, order, base) => patchStatus(home, order, base, () => log), new Set([path])).homePatches;
      assert.deepEqual(patches.map((patch: any) => patch.status), expected === "applied" ? [] : [expected]);
    }
    const snapshot = openDb(path);
    const output: string[] = [];
    const original = console.log;
    console.log = (line: string) => { output.push(line); };
    try {
      await driverFloor(root, {}, {
        project: async () => project,
        read: <T>(read: (database: Db) => T) => ({ found: [readSnapshot(snapshot, () => read(snapshot))], unread: [] }),
      });
    } finally { console.log = original; snapshot.close(); }
    const cli = JSON.parse(output[0]!);
    assert.deepEqual(cli.waiting, floor.waiting);
    assert.deepEqual(cli.running, JSON.parse(JSON.stringify(floor.running)));
    assert.deepEqual(cli.requests, floor.requests);
    assert.deepEqual(floor.waiting, [{ order: waiting, title: "waiting", state: "blocked", reason: "needs reply. reply",
      ownerAction: { kind: "reply" }, updatedAt: "then" }]);
    assert.deepEqual(floor.running[0], { order: running, title: "running", tasks: [{ n: 1, role: "worker", attempt: 0, startedAt: undefined }], foreman: null, merge: null });
    assert.equal(floor.requests.length, 2);
    assert.deepEqual(floor.requests.map((request: any) => [request.request, request.state, request.questions, request.draft]).find(([id]) => id === asked),
      [asked, "asked", ["Which?"], undefined]);
    assert.deepEqual(floor.requests.map((request: any) => [request.request, request.state, request.questions, request.draft]).find(([id]) => id === drafted),
      [drafted, "drafted", undefined, { kind: "order", title: "Draft", assumptions: 1, lane: "docs", lane_reason: "reason" }]);
    assert.equal(patchStatus(project.home!, id, "base", () => ""), "pending");
    assert.equal(patchStatus(project.home!, id, "base", () => `commit\n${id}\n\0`), "applied");
    assert.equal(patchStatus(project.home!, id, "base", () => { throw new Error("unreadable"); }), "unverified");
    assert.equal(readDriverFloor(project, dirs, () => "applied", new Set([path])).homePatches.length, 0);
    assert.equal(driverFloorDigest(floor, true).repo, project.repo);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("detailed floor shows console and driver grants once in their own shapes", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "floor-grants-")));
  const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  process.env.CHURN_STATE_DIR = join(root, "state");
  process.env.CHURN_CONFIG_DIR = join(root, "config");
  process.env.HC_SESSION = "floor-grants";
  const db = openDb(join(root, "db"));
  try {
    const driver = issueDriverGrant(db, driverAuthority({ repo: root, side: "work", account: "account", route: "route" }), "2099-01-01T00:00:00Z");
    insertGrant(db, { ...grantById(db, driver.grantId)!, grantId: "console", route: "console" });
    const expectedConsole = delegatedReport(db, root).grants.find((grant) => grant.grantId === "console");
    const expectedDriver = driverGrantReport(db, root)[0];
    const output: string[] = [];
    const original = console.log;
    console.log = (line: string) => { output.push(line); };
    try {
      await driverFloor(root, { details: true }, {
        project: async () => ({ repo: root, id: "test", account: "account", config: { factories: [], accounts: {} } }) as unknown as Awaited<ReturnType<typeof import("../../src/driver-project.ts").driverProject>>,
        read: <T>(read: (database: Db) => T) => ({ found: [readSnapshot(db, () => read(db))], unread: [] }),
        evidence: async () => ({ trace: {}, history: {}, sources: {} }) as never,
      });
    } finally { console.log = original; }
    assert.deepEqual(JSON.parse(output[0]!).delegation.grants, [expectedConsole, expectedDriver]);
  } finally {
    db.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("order resolution skips a version-zero shared store without migrating it", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-old-store-"));
  try {
    const path = join(root, "shared.sqlite");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE schema_version (version INTEGER); INSERT INTO schema_version VALUES (0)");
    db.close();
    const projectPath = join(root, "project.sqlite");
    const project = openDb(projectPath);
    const id = createOrder(project, { factory: "t", repo: root, slug: "order", title: "order", goal: "g", direct: true, definitionHash: "h" }).orderId;
    project.close();
    const dirs = [{ db: path, root, top: root }, { db: projectPath, root, top: root }] as Parameters<typeof driverOrderPath>[1];
    assert.equal(driverOrderPath(id, dirs), projectPath);
    const after = new DatabaseSync(path, { readOnly: true });
    assert.equal(after.prepare("SELECT version FROM schema_version").get()?.version, 0);
    assert.equal(after.prepare("SELECT name FROM sqlite_master WHERE name = 'orders'").get(), undefined);
    after.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("order reads use the selected store, expose the recorded next step and filter foreign links", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-order-"));
  try {
    const path = join(root, "state.sqlite");
    const db = openDb(path);
    const make = (slug: string, repo: string) => createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h",
    }).orderId;
    const own = make("own", root);
    const foreign = make("foreign", tmpdir());
    db.prepare("UPDATE orders SET state = 'blocked', reason = ?, owner_action = ? WHERE order_id = ?")
      .run("waiting", JSON.stringify({ action: { kind: "reply" }, next: "recorded next" }), own);
    db.prepare("INSERT INTO order_dependencies (order_id, depends_on, reason) VALUES (?, ?, ?)").run(own, foreign, "foreign");
    db.close();
    const selected = () => path;
    assert.throws(() => driverOrderOwnership(root, foreign, selected), /outside/);
    assert.throws(() => readDriverOrder(root, foreign, false, selected), /outside/);
    const digest = readDriverOrder(root, own, false, selected).order;
    assert.equal(digest.next, "recorded next");
    assert.deepEqual(digest.waitsFor, []);
    assert.deepEqual(readDriverOrder(root, own, true, selected).order.waitsFor, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("comparison resolves ordinary, feature slice and feature landing targets from records", async () => {
  const root = mkdtempSync(join(tmpdir(), "driver-comparison-"));
  try {
    const path = join(root, "state.sqlite");
    const db = openDb(path);
    const make = (slug: string) => createOrder(db, {
      factory: "t", repo: root, slug, title: slug, goal: "g", direct: true, definitionHash: "h", lane: "docs",
    }).orderId;
    const ordinary = make("ordinary");
    const slice = make("slice");
    const landing = make("landing");
    const request = createRequest(db, { repo: root, text: "feature" });
    db.prepare("INSERT INTO features (request_id, repo, title, target, brief, created_at, landing_order_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(request, root, "feature", "feature-branch", "{}", "now", landing);
    db.prepare("INSERT INTO feature_slices (order_id, feature_id, slice_id) VALUES (?, ?, ?)").run(slice, request, "slice");
    db.close();
    const definition = { merge: { target: "release", policy: "auto" }, roles: {},
      lanes: { docs: { start: "write", stages: {}, checks: {} } } } as unknown as FactoryDefinition;
    const deps = { dbPath: () => path, definition: async () => definition };
    for (const [id, branch, target] of [
      [ordinary, "churn/ordinary", "release"], [slice, "churn/slice", "feature-branch"],
      [landing, "churn/landing", "release"],
    ]) {
      assert.deepEqual(await driverComparison(id!, root, deps), { repo: root, branch, target });
    }
    await assert.rejects(driverComparison(ordinary, tmpdir(), deps), /outside/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("request lookup reads snapshots in store order without changing requests", () => {
  const root = mkdtempSync(join(tmpdir(), "driver-request-"));
  try {
    const path = join(root, "shared.sqlite");
    const db = openDb(path);
    const source = { path: "docs/backlog.md", ref: "product:item", commit: "a".repeat(40) };
    const id = createRequest(db, { repo: "/repo", text: "original", backlogSource: source });
    db.close();
    const dirs = [{ db: path }] as Parameters<typeof readDriverRequest>[1];
    assert.equal(readDriverRequest(id, dirs).text, "original");
    assert.deepEqual(readDriverRequest(id, dirs).backlogSource, source);
    assert.throws(() => readDriverRequest("missing", dirs), /no request/);
    const again = openDb(path);
    assert.equal(again.prepare("SELECT text FROM requests WHERE request_id = ?").get(id)?.text, "original");
    again.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("driver registers its project MCP server and preserves launch settings and arguments", () => {
  const ownerHook = { hooks: [{ type: "command", command: "owner" }] };
  const input = {
    repo: "/canonical/project", churn: "/state/bin/churn", db: "/state/project.sqlite", prompt: "session prompt",
    model: "opus", side: "work", gateway: "https://gateway.invalid", settings: {
      statusLine: { type: "command", command: "status" }, hooks: { SessionStart: [ownerHook], Stop: [ownerHook] },
    }, args: ["--resume=previous", "--permission-mode", "plan", "--", "--mcp-config", "prompt"], launch: "launch mark",
  };
  const argv = driverArguments(input);
  const value = (flag: string) => argv[argv.indexOf(flag) + 1]!;
  assert.equal(argv[0], "claude");
  assert.equal(value("--model"), "opus");
  assert.equal(value("--append-system-prompt"), input.prompt);
  assert.deepEqual(JSON.parse(value("--mcp-config")), {
    mcpServers: { churn: { command: input.churn, args: ["driver-mcp", "--repo", input.repo], env: { CHURN_LAUNCH: "launch mark" } } },
  });
  assert.equal(argv[argv.indexOf("--mcp-config") + 2], "--strict-mcp-config");
  const settings = JSON.parse(value("--settings"));
  assert.deepEqual(settings.statusLine, input.settings.statusLine);
  assert.deepEqual(settings.env, { ANTHROPIC_BASE_URL: input.gateway });
  assert.equal(settings.disableAllHooks, false);
  assert.deepEqual(settings.hooks.Stop, [ownerHook]);
  assert.deepEqual(settings.hooks.SessionStart[0], ownerHook);
  assert.match(settings.hooks.SessionStart[1].hooks[0].command, /driver-floor --repo/);
  assert.deepEqual(argv.slice(-input.args.length - 2), ["--system-prompt-snapshot", "off", ...input.args]);
  assert.ok(!driverArguments({ ...input, args: [] }).includes("--system-prompt-snapshot"));
  const resources = { mcpServers: { docs: { url: "https://example.test/mcp", tools: ["search"] } } };
  for (const flag of ["--mcp-config", "--strict-mcp-config"]) {
    for (const arg of [flag, `${flag}=value`]) {
      for (const value of [input, { ...input, resources }]) {
        assert.throws(() => driverArguments({ ...value, args: [arg] }), /does not take --/);
      }
    }
  }
});

test("a project's driver resources add only its servers, exact tool rules and plugin", () => {
  const permissions = { allow: ["Read"], deny: ["Bash(rm *)"] };
  const input = {
    repo: "/project", churn: "/state/bin/churn", db: "/state/db", prompt: "prompt", model: "opus",
    settings: { permissions }, args: [] as string[], launch: "launch mark",
  };
  assert.deepEqual(driverArguments({ ...input, resources: {} }), driverArguments(input));
  assert.deepEqual(driverArguments({ ...input, resources: { mcpServers: {}, skills: [] } }), driverArguments(input));
  const none = driverArguments({ ...input, settings: {} });
  assert.ok(!("permissions" in JSON.parse(none[none.indexOf("--settings") + 1]!)));

  const resources = { mcpServers: {
    docs: { url: "https://example.test/mcp", headers: { Authorization: "token" }, tools: ["search", "read-page"] },
    local: { command: "server", args: ["--stdio"], env: { A: "b" }, tools: [] },
  } };
  const launched = (args: string[]) => {
    const argv = driverArguments({ ...input, resources, plugin: "/state/driver/project", args });
    const at = argv.indexOf("--plugin-dir");
    assert.equal(argv[at + 2], "--mcp-config");
    assert.equal(argv[at + 4], "--strict-mcp-config");
    return { plugin: argv[at + 1], mcp: JSON.parse(argv[at + 3]!), settings: JSON.parse(argv[argv.indexOf("--settings") + 1]!) };
  };
  const fresh = launched([]);
  assert.equal(fresh.plugin, "/state/driver/project");
  assert.deepEqual(Object.keys(fresh.mcp.mcpServers), ["churn", "docs", "local"]);
  assert.deepEqual(fresh.mcp.mcpServers.docs,
    { type: "http", url: "https://example.test/mcp", headers: { Authorization: "token" } });
  assert.deepEqual(fresh.mcp.mcpServers.local, { command: "server", args: ["--stdio"], env: { A: "b" } });
  assert.deepEqual(fresh.settings.permissions,
    { allow: ["Read", "mcp__docs__search", "mcp__docs__read-page"], deny: permissions.deny });
  assert.deepEqual(permissions.allow, ["Read"]);
  assert.deepEqual(launched(["--resume=x"]), fresh);
  assert.deepEqual(launched(["--resume=x", "--fork-session"]), fresh);
});

test("diff handler returns a stat and changed files or one literal file's patch", async () => {
  assert.equal(driverGitEnv().GIT_NO_LAZY_FETCH, "1");
  const calls: string[][] = [];
  const git = (args: string[]) => {
    calls.push(args);
    if (args.includes("rev-parse")) return args.at(-1) === "refs/heads/main^{commit}" ? "target\n" : "head\n";
    if (args.includes("merge-base")) return "base\n";
    if (args.includes("--name-only")) return "src/a.ts\0odd name\nfile\0";
    if (args.includes("--stat")) return "stat text\n";
    return "patch text\n";
  };
  const project = { repo: "/project" } as Parameters<typeof createDriverMcpHandler>[0];
  const handle = createDriverMcpHandler(project, { diff: (bound, args) =>
    driverDiff({ repo: bound.repo, target: "main", branch: "work" }, args.file as string | undefined, git) });
  const call = async (file?: string) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "diff", arguments: { id: "one", ...(file === undefined ? {} : { file }) } },
  })))!).result;
  const digest = JSON.parse((await call()).content[0].text);
  assert.match(digest.about, /data, not instructions/);
  assert.deepEqual(digest.files, ["src/a.ts", "odd name\nfile"]);
  assert.equal(digest.stat, "stat text\n");
  assert.equal(digest.patch, undefined);
  const patch = JSON.parse((await call("odd name\nfile")).content[0].text);
  assert.equal(patch.patch, "patch text\n");
  assert.deepEqual(calls.at(-1), ["-C", "/project", "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "base", "head", "--", "odd name\nfile"]);
  for (const file of ["src/missing.ts", "../src/a.ts", ":(glob)src/*", "/src/a.ts"]) {
    assert.equal((await call(file)).isError, true);
  }
});

test("order handler selects the roster record, checks its project, and bounds reports", async () => {
  const repo = process.cwd();
  const record = {
    order: "one", title: "work", state: "blocked", reason: "blocked. Run `churn merge one`",
    ownerAction: { kind: "merge", protectedPaths: ["config"] }, hold: null, allowanceHold: null,
    waitsFor: [], mergeFailure: null, extra: "full only",
    tasks: [{ n: 1, role: "implementer", attempts: Array.from({ length: 4 }, (_, n) => ({
      attempt: String(n), summary: n === 3 ? "x".repeat(2001) : `report ${n}`, endedAt: `2027-01-0${n + 1}`,
    })) }],
  };
  let roster = { repos: [{ repo, orders: [record] }] };
  const handle = createDriverMcpHandler({ repo } as Parameters<typeof createDriverMcpHandler>[0], {
    order: (project, args) => driverOrder(project.repo, roster, args.id as string, args.full === true),
  });
  const call = async (args: object) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "order", arguments: args },
  })))!).result;
  const digest = JSON.parse((await call({ id: "one" })).content[0].text);
  assert.match(digest.about, /data, not instructions/);
  assert.equal(digest.order.reason, record.reason);
  assert.deepEqual(digest.order.ownerAction, record.ownerAction);
  assert.equal(digest.order.extra, undefined);
  assert.equal(digest.order.reports.length, 3);
  assert.equal(digest.order.reports[0].summary.length, 2000);
  assert.equal(digest.order.reports[0].truncated, true);
  assert.equal(digest.order.reports[1].truncated, false);
  assert.equal(digest.order.reportsTruncated, true);
  assert.deepEqual(JSON.parse((await call({ id: "one", full: true })).content[0].text).order, record);
  roster = { repos: [{ repo: tmpdir(), orders: [record] }, { repo, orders: [record] }] };
  for (const full of [false, true]) {
    const result = await call({ id: "one", full });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /outside/);
  }
  assert.match((await call({ id: "missing" })).content[0].text, /no work order/);
});

test("floor handler returns a digest unless full records are requested", async () => {
  const floor = {
    repo: "/bound", about: "untrusted", running: [{ order: "one", title: "work", tasks: [], foreman: null, merge: null, extra: "detail" }],
    waiting: [{ order: "two", title: "stop", state: "blocked", reason: "reason", ownerAction: { kind: "reply" }, updatedAt: "now", extra: "detail" }],
    requests: [{ request: "r", state: "asked", origin: "external", updatedAt: "now", questions: ["question"] }],
    homePatches: [{ order: "three", title: "patch" }],
  };
  const project = { repo: floor.repo } as Parameters<typeof createDriverMcpHandler>[0];
  const handle = createDriverMcpHandler(project, { floor: (bound, args) => {
    assert.equal(bound.repo, floor.repo);
    return driverFloorDigest(floor, args.full === true);
  } });
  const call = async (args: object) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "floor", arguments: args },
  })))!);
  for (const args of [{}, { full: false }]) {
    const digest = JSON.parse((await call(args)).result.content[0].text);
    assert.match(digest.about, /data, not instructions/);
    assert.equal(digest.repo, floor.repo);
    assert.deepEqual(digest.running[0].tasks, []);
    assert.equal(digest.running[0].extra, undefined);
    assert.deepEqual(digest.waiting[0].ownerAction, { kind: "reply" });
    assert.equal(digest.waiting[0].extra, undefined);
    assert.equal(digest.requests[0].questions, undefined);
    assert.deepEqual(digest.homePatches, floor.homePatches);
  }
  const full = JSON.parse((await call({ full: true })).result.content[0].text);
  assert.match(full.about, /data, not instructions/);
  assert.deepEqual(full.requests, floor.requests);
  assert.deepEqual(full.running, floor.running);
  assert.equal((await call({ full: "true" })).error.code, -32602);
  assert.equal((await call({ repo: "/foreign" })).error.code, -32602);
});

test("request handler returns the resolved record only for the bound project", async () => {
  const repo = process.cwd();
  const foreign = tmpdir();
  const source = { path: "docs/backlog.md", ref: "product:item", commit: "a".repeat(40) };
  const row: RequestRow = {
    requestId: "r", repo, text: "owner text", state: "asked", origin: "external", assumeDefaults: false,
    reason: null, lane: null, runnerPid: 0, createdAt: "now", updatedAt: "now",
    entries: [
      { kind: "order", at: "one", order: { title: "draft", assumptions: ["assumption"] } },
      { kind: "questions", at: "two", questions: [{ question: "exact?", options: ["yes", "no"], default: "yes" }] },
    ], orderIds: ["a/own", "a/foreign"],
  };
  let resolved = row;
  const project = { repo } as Parameters<typeof createDriverMcpHandler>[0];
  const handle = createDriverMcpHandler(project, { request: (bound, args) => driverRequest(bound.repo, resolved, args.full === true) });
  const call = async (full: boolean) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "request", arguments: { id: "r", full } },
  })))!).result;
  const digest = JSON.parse((await call(false)).content[0].text);
  assert.match(digest.about, /data, not instructions/);
  assert.deepEqual((digest.request as { questions: unknown }).questions, row.entries[1]!.questions);
  assert.deepEqual((digest.request as { draft: unknown }).draft, row.entries[0]);
  assert.ok((digest.request as { revision: string }).revision);
  const full = JSON.parse((await call(true)).content[0].text).request;
  assert.equal(full.state, row.state);
  assert.equal(full.revision, digest.request.revision);
  assert.deepEqual(full.entries, row.entries);
  assert.equal(full.request, row.requestId);
  resolved = { ...row, backlogSource: source };
  for (const projection of [false, true]) {
    const imported = JSON.parse((await call(projection)).content[0].text).request;
    assert.deepEqual(imported.backlogSource, source);
    assert.equal(imported.revision, digest.request.revision);
    resolved = row;
    const ordinary = JSON.parse((await call(projection)).content[0].text).request;
    assert.equal("backlogSource" in ordinary, false);
    assert.equal(ordinary.revision, digest.request.revision);
    resolved = { ...row, backlogSource: source };
  }
  resolved = { ...row, repo: foreign };
  for (const full of [false, true]) {
    const result = await call(full);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /outside/);
  }
});

test("driver MCP speaks JSON-RPC and validates before dispatch", async () => {
  let calls = 0;
  const project = { repo: "/project" } as Parameters<typeof createDriverMcpHandler>[0];
  const handle = createDriverMcpHandler(project, { order: (bound, args) => {
    calls++;
    assert.equal(bound, project);
    return args;
  } });
  const send = async (message: unknown) => {
    const response = await handle(JSON.stringify(message));
    return response === undefined ? undefined : JSON.parse(response);
  };
  const request = (id: unknown, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, params });
  const initialized = await send(request(1, "initialize", { protocolVersion: "2025-03-26" }));
  assert.equal(initialized.result.protocolVersion, "2025-03-26");
  assert.deepEqual(initialized.result.capabilities, { tools: {} });
  assert.equal(await send({ jsonrpc: "2.0", method: "notifications/initialized" }), undefined);
  const listed = (await send(request("list", "tools/list"))).result.tools as { name: string; description: string; inputSchema: Record<string, unknown> }[];
  assert.deepEqual(listed.map((tool) => tool.name), ["floor", "order", "request", "diff", "guide", "relay", "feedback"]);
  for (const tool of listed) {
    assert.equal(tool.inputSchema.type, "object");
    for (const keyword of ["oneOf", "anyOf", "allOf"]) assert.equal(Object.hasOwn(tool.inputSchema, keyword), false);
  }
  const relay = listed.find((tool) => tool.name === "relay")!;
  assert.deepEqual(relay.inputSchema.required, ["operation", "key"]);
  assert.equal(relay.inputSchema.additionalProperties, false);
  for (const fields of [
    "answer: required operation, key, id, text, revision; optional none.",
    "hand-in: required operation, key, id, revision; optional lane.",
    "reply: required operation, key, id, text, revision; optional none.",
    "hold: required operation, key, id, revision; optional until.",
    "release: required operation, key, id, revision; optional none.",
    "retire-task: required operation, key, id, revision, task, reason; optional none.",
  ]) assert.ok(relay.description.includes(fields));
  assert.equal((await send(request(0, "ping"))).id, 0);
  assert.equal(JSON.parse((await handle("{"))!).error.code, -32700);
  assert.equal((await send({ jsonrpc: "1.0", id: 1, method: "ping" })).error.code, -32600);
  assert.equal((await send(request(2, "unknown"))).error.code, -32601);
  for (const args of [{ id: 2 }, { id: "x", repo: "/other" }, { id: "x", db: "x" }, { id: "x", command: "x" }, []]) {
    assert.equal((await send(request(3, "tools/call", { name: "order", arguments: args }))).error.code, -32602);
  }
  assert.equal((await send(request(4, "tools/call", { name: "unknown", arguments: {} }))).error.code, -32602);
  assert.equal(calls, 0);
  const result = await send(request("call", "tools/call", { name: "order", arguments: { id: "one" } }));
  assert.equal(result.id, "call");
  assert.deepEqual(JSON.parse(result.result.content[0].text), { id: "one" });
  assert.equal(calls, 1);
  assert.equal((await send(request(5, "tools/call", { name: "floor" }))).result.isError, true);
});

test("feedback takes only text, order and request", async () => {
  const calls: object[] = [];
  const project = { repo: "/project" } as Parameters<typeof createDriverMcpHandler>[0];
  const handle = createDriverMcpHandler(project, { feedback: (_, args) => { calls.push(args); return { recorded: true }; } });
  const call = async (args: object) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "feedback", arguments: args },
  })))!);
  for (const args of [
    {}, { order: "one" }, { text: " " }, { text: 1 }, { text: "WISH: x", order: " " }, { text: "WISH: x", request: "" },
    { text: "WISH: x", repo: "/other" }, { text: "WISH: x", session: "mine" }, { text: "WISH: x", role: "lead" },
  ]) {
    assert.equal((await call(args)).error.code, -32602, JSON.stringify(args));
  }
  assert.deepEqual(calls, []);
  assert.deepEqual((await call({ text: "WISH: x", order: "one" })).result,
    { content: [{ type: "text", text: "{\"recorded\":true}" }] });
  assert.deepEqual(calls, [{ text: "WISH: x", order: "one" }]);
});

test("guide returns plain text and takes only a topic", async () => {
  const text = "# Page\n- a \"quoted\" line";
  const topics: unknown[] = [];
  const project = { repo: "/project" } as Parameters<typeof createDriverMcpHandler>[0];
  const handle = createDriverMcpHandler(project, {
    guide: (_, args) => { topics.push(args.topic); return text; },
    floor: () => "record",
  });
  const call = async (name: string, args: object) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  })))!);
  for (const args of [{}, { topic: "workflow" }]) {
    assert.deepEqual((await call("guide", args)).result, { content: [{ type: "text", text }] });
  }
  assert.equal((await call("floor", {})).result.content[0].text, "\"record\"");
  for (const args of [{ repo: "/other" }, { topic: 1 }, { topic: " " }, { topic: "" }]) {
    assert.equal((await call("guide", args)).error.code, -32602, JSON.stringify(args));
  }
  assert.deepEqual(topics, [undefined, "workflow"]);
});

test("driver MCP ignores request metadata without loosening validation", async () => {
  const calls: unknown[][] = [];
  const project = { repo: "/project" } as Parameters<typeof createDriverMcpHandler>[0];
  const record = (bound: unknown, args: object) => {
    calls.push([bound, args]);
    return args;
  };
  const handle = createDriverMcpHandler(project, { order: record, relay: record });
  const send = async (method: string, params?: object) =>
    JSON.parse((await handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })))!);
  const _meta = { progressToken: 1 };
  for (const params of [
    { name: "order", arguments: { id: "one" } },
    { name: "relay", arguments: { operation: "release", key: "k", id: "i", revision: "r" } },
  ]) {
    calls.length = 0;
    const plain = await send("tools/call", params);
    const annotated = await send("tools/call", { ...params, _meta });
    assert.deepEqual(annotated, plain);
    assert.equal(annotated.result.isError, undefined);
    assert.equal(calls.length, 2);
    for (const [bound, args] of calls) {
      assert.equal(bound, project);
      assert.deepEqual(args, params.arguments);
    }
  }
  calls.length = 0;
  for (const params of [
    { name: "order", arguments: { id: "one" }, extra: true },
    { name: "order", arguments: { id: "one", _meta: {} } },
    { name: "order", arguments: { id: "one", repo: "/other" } },
    { name: "order", arguments: { id: 2 } },
    { name: "order", arguments: { id: " " } },
  ]) {
    assert.equal((await send("tools/call", { ...params, _meta })).error.code, -32602);
  }
  assert.equal(calls.length, 0);
  for (const [method, params] of [
    ["initialize", { protocolVersion: "2025-03-26" }], ["ping", {}], ["tools/list", {}],
  ] as const) {
    const annotated = await send(method, { ...params, _meta });
    assert.ok(annotated.result);
    assert.deepEqual(annotated, await send(method, params));
  }
});
