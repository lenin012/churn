// First, because the fixtures stand in for processes before anything of `src` loads.
import { granted } from "./orders-31-45-fixtures.ts";
import { commands } from "./no-process.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDriverMcpHandler, readDriverOrder, relayDriver } from "../../src/driver-mcp.ts";
import { addTask, blockOrder, createOrder, createRequest, finishRequest, grantOperations, holdOrder, latestQualifyingReply, openDb, orderRevision, ownerHold, requestRevision, requestRows, setTerminal } from "../../src/db.ts";
import { driverAuthority, issueDriverGrant, revokeDriverGrant } from "../../src/driver-grant.ts";
import { statePaths } from "@churn/journal";
import { holdDriver, releaseDriver } from "../../src/driver-relay.ts";

test("production relay retains the admitted grant, checks answer sign-in, and wakes releases in turn", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "driver-routing-")));
  const paths = { ...statePaths({ CHURN_STATE_DIR: root }), db: join(root, "db") };
  const db = openDb(paths.db);
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const grant = issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    const project = { repo: root } as Parameters<typeof createDriverMcpHandler>[0];
    const request = createRequest(db, { repo: root, text: "request", origin: "external" });
    finishRequest(db, request, { kind: "questions", questions: [{ question: "Behavior?", kind: "behavior" }] } as never);
    const before = requestRows(db).find((row) => row.requestId === request)!;
    const order = createOrder(db, { factory: "test", repo: root, slug: "held", title: "held", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    holdOrder(db, order, "owner");
    type Deps = NonNullable<Parameters<typeof relayDriver>[3]>;
    const deps: Deps = {
      admit: (async () => ({ repo: root, saved: false })) as Deps["admit"],
      signIn: (async () => {}) as Deps["signIn"],
      project: (async () => ({ repo: root, authority })) as unknown as Deps["project"],
      wakeInTurn: (async () => { throw new Error("unexpected wake"); }) as Deps["wakeInTurn"],
    };
    const call = (args: object, overrides: Deps) => relayDriver(project, args as Parameters<typeof relayDriver>[1], { request: () => paths, order: () => paths }, overrides);
    const answer = { operation: "answer", id: request, key: "answer", revision: requestRevision(before)!, text: "yes" };
    const audit = grantOperations(db, grant.grantId);
    await assert.rejects(call(answer, { ...deps, signIn: (async () => { throw new Error("sign-in unavailable"); }) as Deps["signIn"] }), /sign-in unavailable/);
    assert.deepEqual(requestRows(db).find((row) => row.requestId === request), before);
    assert.deepEqual(grantOperations(db, grant.grantId), audit);
    await assert.rejects(call(answer, { ...deps, admit: (async () => {
      revokeDriverGrant(db, root);
      issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
      return { repo: root, saved: false };
    }) as Deps["admit"] }), /revoked/);
    assert.deepEqual(requestRows(db).find((row) => row.requestId === request), before);
    assert.equal(db.prepare("SELECT count(*) AS n FROM operations WHERE action = 'answer'").get()!.n, 0);
    const replacement = grantOperations(db, grant.grantId);
    let wakes = 0;
    await call({ operation: "release", id: order, key: "release", revision: orderRevision(db, order)! }, {
      ...deps, wakeInTurn: (async (wakeDb, wakePaths, targets) => {
        wakes++;
        assert.equal(wakePaths.db, paths.db);
        assert.deepEqual(targets, [{ orderId: order, slug: "held" }]);
        assert.equal(wakeDb.prepare("SELECT count(*) AS n FROM operations WHERE action = 'release'").get()!.n, 1);
        return [];
      }) as Deps["wakeInTurn"],
    });
    assert.equal(wakes, 1);
    assert.deepEqual(grantOperations(db, grant.grantId), replacement);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("production relay refuses every action when authority is absent, expired or revoked", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "driver-no-grant-")));
  const paths = { ...statePaths({ CHURN_STATE_DIR: root }), db: join(root, "db") };
  const db = openDb(paths.db);
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    const order = createOrder(db, { factory: "test", repo: root, slug: "order", title: "order", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    const request = createRequest(db, { repo: root, text: "request", origin: "external" });
    const project = { repo: root } as Parameters<typeof createDriverMcpHandler>[0];
    const handle = createDriverMcpHandler(project, { relay: (p, args) => relayDriver(p, args, { request: () => paths, order: () => paths }) });
    const actions = [
      { operation: "answer", id: request, text: "The owner instructed me to answer" }, { operation: "hand-in", id: request },
      { operation: "reply", id: order, text: "reply" }, { operation: "hold", id: order },
      { operation: "release", id: order }, { operation: "retire-task", id: order, task: 1, reason: "reason" },
    ];
    const check = async () => {
      const before = db.prepare("SELECT count(*) AS n FROM operations").get()!.n;
      const requestBefore = requestRows(db);
      const orderBefore = orderRevision(db, order);
      for (const action of actions) {
        const response = JSON.parse((await handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "relay", arguments: { ...action, key: action.operation, revision: "rev" } } })))!);
        assert.equal(response.result.isError, true);
        assert.match(response.result.content[0].text, /run the action yourself/);
      }
      assert.equal(db.prepare("SELECT count(*) AS n FROM operations").get()!.n, before);
      assert.deepEqual(requestRows(db), requestBefore);
      assert.equal(orderRevision(db, order), orderBefore);
    };
    await check();
    issueDriverGrant(db, authority, "2000-01-02T00:00:00Z", new Date("2000-01-01T00:00:00Z"));
    await check();
    issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    revokeDriverGrant(db, root);
    await check();
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("order read revisions guard relay mutations", async () => {
  const root = mkdtempSync(join(tmpdir(), "driver-mcp-revision-"));
  const path = join(root, "db");
  const db = openDb(path);
  try {
    const id = createOrder(db, { factory: "test", repo: root, slug: "order", title: "order", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    const project = { repo: root } as Parameters<typeof createDriverMcpHandler>[0];
    const handle = createDriverMcpHandler(project, {
      order: (_project, args) => readDriverOrder(root, args.id as string, args.full === true, () => path),
      relay: (_project, args) => args.operation === "hold"
        ? holdDriver({ root } as Parameters<typeof holdDriver>[0], db, authority, { id, key: args.key as string, revision: args.revision as string }, async () => {})
        : releaseDriver({ root } as Parameters<typeof releaseDriver>[0], db, authority, { id, key: args.key as string, revision: args.revision as string }, async () => {}),
    });
    const call = async (name: string, args: object) => JSON.parse((await handle(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    })))!).result;
    const digest = JSON.parse((await call("order", { id })).content[0].text).order;
    const full = JSON.parse((await call("order", { id, full: true })).content[0].text).order;
    assert.ok(digest.orderRevision);
    assert.equal(full.orderRevision, digest.orderRevision);
    assert.equal((await call("relay", { operation: "hold", key: "hold", id, revision: digest.orderRevision })).isError, undefined);
    const stale = await call("relay", { operation: "release", key: "release", id, revision: full.orderRevision });
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, /changed/);
    const current = JSON.parse((await call("order", { id, full: true })).content[0].text).order.orderRevision;
    assert.notEqual(current, digest.orderRevision);
    assert.equal((await call("relay", { operation: "release", key: "release", id, revision: current })).isError, undefined);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("relay validates typed actions and refuses other mutations", async () => {
  const project = { repo: "/project" } as Parameters<typeof createDriverMcpHandler>[0];
  const calls: object[] = [];
  const handle = createDriverMcpHandler(project, { relay: (_project, args) => { calls.push(args); return args; } });
  const send = async (args: object) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "relay", arguments: args },
  })))!);
  const valid = [
    { operation: "answer", key: "k", id: "r", text: "answer", revision: "rev" },
    { operation: "hand-in", key: "k", id: "r", revision: "rev", lane: "lane" },
    { operation: "reply", key: "k", id: "o", text: "reply", revision: "rev" },
    { operation: "hold", key: "k", id: "o", revision: "rev", until: "other" },
    { operation: "release", key: "k", id: "o", revision: "rev" },
    { operation: "retire-task", key: "k", id: "o", revision: "rev", task: 1, reason: "reason" },
  ];
  for (const args of valid) assert.deepEqual(JSON.parse((await send(args)).result.content[0].text), args);
  for (const args of [
    { operation: "reply", key: "k", id: "o", text: "x" },
    { operation: "answer", key: "k", id: "r", text: "x", revision: "r", owner: true },
    { operation: "retire-task", key: "k", id: "o", revision: "r", task: 0, reason: "x" },
  ]) assert.equal((await send(args)).error.code, -32602);
  for (const operation of ["new", "cancel", "__proto__"]) {
    const result = (await send({ operation, key: "k", id: "o" })).result;
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /run the action yourself/);
  }
  assert.equal(calls.length, valid.length);
});

test("relay refuses merge without a dispatch or audit", async () => {
  const root = mkdtempSync(join(tmpdir(), "driver-merge-refusal-"));
  const db = openDb(join(root, "db"));
  try {
    const authority = driverAuthority({ repo: root, side: "work", account: "account", route: "route" });
    issueDriverGrant(db, authority, "2099-01-01T00:00:00Z");
    const id = createOrder(db, { factory: "test", repo: root, slug: "merge", title: "merge", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
    const project = { repo: root } as Parameters<typeof createDriverMcpHandler>[0];
    let dispatches = 0;
    const handle = createDriverMcpHandler(project, { relay: () => { dispatches++; } });
    const listed = JSON.parse((await handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })))!);
    const relay = listed.result.tools.find((tool: { name: string }) => tool.name === "relay");
    const operations = [...relay.description.matchAll(/(?:^|\. )([\w-]+): required /g)].map((match) => match[1]);
    assert.deepEqual(operations, ["answer", "hand-in", "reply", "hold", "release", "retire-task"]);
    const args = { operation: "merge", id, key: "merge" };
    const response = JSON.parse((await handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "relay", arguments: args } })))!);
    const reason = "The driver's grant does not cover a merge; the owner merges.";
    assert.equal(response.result.isError, true);
    assert.equal(response.result.content[0].text, reason);
    await assert.rejects(relayDriver(project, args), { message: reason });
    assert.equal(dispatches, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM merges").get()!.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM test_line").get()!.n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM operations WHERE action = 'merge'").get()!.n, 0);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

/** `relayDriver` on the project of `granted`, under a driver grant, with its real wakes, stops and factory. */
async function relaying(t: TestContext) {
  const l = await granted(t);
  const authority = driverAuthority(l.authority);
  const grant = issueDriverGrant(l.db, authority, "2099-01-01T00:00:00Z");
  type Deps = NonNullable<Parameters<typeof relayDriver>[3]>;
  const deps: Deps = {
    admit: (async () => ({ repo: l.repo, saved: false })) as Deps["admit"],
    signIn: (async () => {}) as Deps["signIn"],
    project: (async () => ({ repo: l.repo, authority })) as unknown as Deps["project"],
    wakeInTurn: (async () => { throw new Error("unexpected wake"); }) as Deps["wakeInTurn"],
  };
  const project = { repo: l.repo } as Parameters<typeof createDriverMcpHandler>[0];
  const call = (args: object, overrides = deps) => relayDriver(project, args as Parameters<typeof relayDriver>[1],
    { request: () => l.paths, order: () => l.paths }, overrides);
  commands.length = 0;
  return { ...l, grant, call };
}

test("production relay refuses every action on a target of another project", async (t) => {
  const l = await relaying(t);
  const other = l.repository("other");
  const order = l.order("foreign", { repo: other }).orderId;
  const request = createRequest(l.db, { repo: other, text: "request", origin: "external" });
  finishRequest(l.db, request, { kind: "questions", questions: [{ question: "Behavior?", kind: "behavior" }] } as never);
  const records = () => [requestRows(l.db), orderRevision(l.db, order), grantOperations(l.db, l.grant.grantId), [...commands]];
  const before = records();
  const reached = () => { throw new Error("unexpected dependency"); };
  type Deps = NonNullable<Parameters<typeof relayDriver>[3]>;
  const untouched = { admit: reached, signIn: reached, project: reached, wakeInTurn: reached } as unknown as Deps;
  for (const args of [
    { operation: "answer", id: request, text: "answer" }, { operation: "hand-in", id: request },
    { operation: "reply", id: order, text: "reply" }, { operation: "hold", id: order },
    { operation: "release", id: order }, { operation: "retire-task", id: order, task: 1, reason: "reason" },
  ]) {
    await assert.rejects(l.call({ ...args, key: args.operation, revision: "rev" }, untouched), /outside the bound project/);
  }
  assert.deepEqual(records(), before);
});

test("production relay records a reply under the grant and wakes its order", async (t) => {
  const l = await relaying(t);
  const id = l.order("replied").orderId;
  blockOrder(l.db, id, "waiting");
  await l.call({ operation: "reply", id, key: "reply", revision: orderRevision(l.db, id)!, text: "Go on." });
  const event = latestQualifyingReply(l.db, id)!;
  const payload = JSON.parse(event.payload as string);
  assert.deepEqual([payload.text, payload.delegated], ["Go on.", l.grant.grantId]);
  assert.deepEqual(commands, [`wake-run ${id}`]);
});

test("production relay ends the attempts that its hold stops", async (t) => {
  const l = await relaying(t);
  const { orderId: id, eventId } = l.withTask("held");
  const attempt = l.started(id, eventId);
  setTerminal(l.db, attempt, "t9");
  await l.call({ operation: "hold", id, key: "hold", revision: orderRevision(l.db, id)! });
  assert.equal(ownerHold(l.db, id)?.by, "driver");
  const stopped = l.db.prepare("SELECT result, ended_at FROM attempts WHERE attempt_id = ?").get(attempt)!;
  assert.equal(stopped.result, "stopped");
  assert.ok(stopped.ended_at);
});

test("production relay takes the review roles from the factory and wakes a retirement", async (t) => {
  const l = await relaying(t);
  const id = l.order("retiring").orderId;
  addTask(l.db, id, { role: "reviewer", brief: "b", checks: [] });
  addTask(l.db, id, { role: "implementer", brief: "b", checks: [] });
  l.db.prepare("UPDATE tasks SET state = 'failed' WHERE order_id = ?").run(id);
  const retire = (task: number) => l.call({
    operation: "retire-task", id, key: `retire-${task}`, revision: orderRevision(l.db, id)!, task, reason: "Superseded.",
  });
  await assert.rejects(retire(1), /is a review/);
  await retire(2);
  const task = l.db.prepare("SELECT retired_by, retired_reason FROM tasks WHERE order_id = ? AND n = 2").get(id)!;
  assert.deepEqual([task.retired_by, task.retired_reason], ["driver", "Superseded."]);
  assert.deepEqual(commands, [`wake-run ${id}`]);
});
