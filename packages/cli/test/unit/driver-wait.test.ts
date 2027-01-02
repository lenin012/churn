import assert from "node:assert/strict";
import { test } from "node:test";
// The standalone helper deliberately has no TypeScript API.
// @ts-expect-error No declarations for the standalone script.
import { wait } from "../../../../skills/churn-driver/wait.mjs";

test("short polls preserve the full responses and advance the outbox cursor", async () => {
  const repo = "/project";
  const updatedAt = "u";
  const open = (order: string, extra: object = {}) => ({
    order, state: "open", updatedAt, tasks: [], waitsFor: [], queued: true, foreman: null, linePlace: null,
    merge: null, hold: null, allowanceHold: null, ...extra,
  });
  const finishedShort = {
    order: "patch", slug: "patch", title: "Patch", state: "merged", lane: null, mergedCommit: "abc123",
    updatedAt, unreadReply: false, attemptCount: 1,
    homePatch: { patch: "/patch", base: "base", command: "churn home approve" },
  };
  const { attemptCount, ...finishedFields } = finishedShort;
  const finished = { ...finishedFields, tasks: [{ attempts: [{ attempt: "finished-attempt" }] }] };
  const orders = [finished, open("long", { tasks: [{ state: "running", attempts: [
    { attempt: "a1", startedAt: "1970-01-01T00:00:00.000Z" },
  ] }] }), open("held", { allowanceHold: { window: "session", model: null, until: null } })];
  const requests = [
    { request: "failed", repo, state: "failed", reason: "failure", updatedAt, entries: [] },
    { request: "asked", repo, state: "asked", updatedAt, entries: [] },
    { request: "drafted", repo, state: "drafted", updatedAt, entries: [{ kind: "feature", feature: {} }] },
    { request: "done", repo, state: "handed_in", origin: "owner", createdAt: "t", entries: [] },
  ];
  const run = async (short: boolean) => {
    let time = 2_000;
    let poll = 0;
    const calls: string[][] = [];
    const read = (...args: string[]) => {
      calls.push(args);
      if (args[0] === "outbox") {
        poll++;
        return poll === 1 ? { cursor: 4, events: [] } : { cursor: 7, events: [
          { name: "order.merged", data: { id: "slice" } },
          { name: "order.merged", data: { id: "land" } },
        ] };
      }
      if (args[0] === "roster") return { repos: [{ repo, features: [{ slices: [{ order: "slice" }] }],
        orders: poll === 1 ? [] : short ? [finishedShort, ...orders.slice(1)] : orders }] };
      return { requests: poll === 1 ? [] : short ? [...requests.slice(0, 3),
        { request: "done", repo, state: "handed_in", origin: "owner", createdAt: "t" }] : requests };
    };
    const lines = await wait(new Set(), undefined, { repo, read, now: () => time,
      delay: async (ms: number) => { time += ms; }, poll: 100, longAttempt: 1_000, grace: 100, heartbeat: 1_000 });
    assert.deepEqual(calls, [
      ["outbox", "--json", "--after", "0", "--repo", repo], ["roster", "--json", "--short"],
      ["curate", "list", "--json", "--short"],
      ["outbox", "--json", "--after", "4", "--repo", repo], ["roster", "--json", "--short"],
      ["curate", "list", "--json", "--short"],
    ]);
    return lines.map((line: object) => JSON.stringify(line)).join("\n");
  };
  const full = await run(false);
  assert.equal(await run(true), full);
  assert.equal(full, [
    { reason: "merged", key: "merged:land", order: "land", cursor: 7 },
    { reason: "home-patch", key: "home-patch:patch", order: "patch", cursor: 7 },
    { reason: "long-attempt", key: "long-attempt:a1", order: "long", attempt: "a1", startedAt: "1970-01-01T00:00:00.000Z", cursor: 7 },
    { reason: "allowance-hold", key: "allowance-hold:session::", until: null, orders: ["held"], cursor: 7 },
    { reason: "request-failed", key: "request-failed:failed:u", request: "failed", message: "failure", cursor: 7 },
    { reason: "answer", key: "answer:asked:u", request: "asked", cursor: 7 },
    { reason: "hand-in", key: "hand-in:drafted:u", request: "drafted", cursor: 7 },
  ].map((line) => JSON.stringify(line)).join("\n"));
});

test("deadline bounds each read and replays an incomplete poll with its cursor and keys", async () => {
  let time = 0;
  const budgets: number[] = [];
  const common = { repo: "/project", now: () => time, delay: async (ms: number) => { time += ms; },
    poll: 50, longAttempt: 1000, grace: 100, heartbeat: 1000, deadline: 100 };
  const timedRead = (timeout: number, ...args: string[]) => {
    budgets.push(timeout);
    time += 30;
    if (args[0] === "outbox") return { cursor: 8, events: [{ name: "order.merged", data: { id: "new" } }] };
    if (args[0] === "roster") return { repos: [{ repo: "/project", orders: [], features: [] }] };
    throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
  };
  const heartbeat = await wait(new Set(["merged:old"]), 5, { ...common, timedRead });
  assert.deepEqual(heartbeat, [{ reason: "heartbeat", cursor: 5 }]);
  assert.deepEqual(budgets, [100, 70, 40]);
  time = 0;
  const replay = await wait(new Set(["merged:old"]), heartbeat[0].cursor, { ...common,
    timedRead: (_timeout: number, ...args: string[]) => args[0] === "outbox" ?
      { cursor: 8, events: [{ name: "order.merged", data: { id: "old" } }, { name: "order.merged", data: { id: "new" } }] } :
      args[0] === "roster" ? { repos: [{ repo: "/project", orders: [], features: [] }] } : { requests: [] } });
  assert.deepEqual(replay, [{ reason: "merged", key: "merged:new", order: "new", cursor: 8 }]);
});

test("deadline bounds delay and preserves an unfinished initial baseline", async () => {
  let time = 0;
  const lines = await wait(new Set(), undefined, { repo: "/project", now: () => time,
    delay: async (ms: number) => { assert.equal(ms, 20); time += ms; }, poll: 100, longAttempt: 1000,
    grace: 100, heartbeat: 1000, deadline: 20,
    timedRead: (_timeout: number, ...args: string[]) => args[0] === "outbox" ? { cursor: 3, events: [] } :
      args[0] === "roster" ? { repos: [] } : { requests: [] } });
  assert.deepEqual(lines, [{ reason: "heartbeat", cursor: 3 }]);
  time = 0;
  const initial = await wait(new Set(), undefined, { repo: "/project", now: () => time, deadline: 1,
    timedRead: () => { throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }); } });
  assert.deepEqual(initial, [{ reason: "heartbeat" }]);
});

/**
 * Polls 10 apart, of which a lock stops the read `at` of those in `locked`, counted from 1. Until the cursor is 8, the
 * outbox holds a landing.
 */
function locking(locked: number[], at = "outbox") {
  let time = 0;
  let polls = 0;
  const cursors: string[] = [];
  const delays: number[] = [];
  const read = (...args: string[]) => {
    if (args[0] === "outbox") {
      polls++;
      cursors.push(args[3]!);
    }
    if (args[0] === at && locked.includes(polls)) throw Object.assign(new Error("database is locked"), { locked: true });
    if (args[0] === "roster") return { repos: [] };
    if (args[0] === "curate") return { requests: [] };
    return { cursor: 8, events: Number(args[3]) < 8 ? [{ name: "order.merged", data: { id: "new" } }] : [] };
  };
  const options = { repo: "/project", read, now: () => time, delay: async (ms: number) => { delays.push(ms); time += ms; },
    poll: 10, longAttempt: 1000, grace: 100, heartbeat: 1000 };
  return { options, cursors, delays };
}

test("a locked poll keeps the cursor, and the next complete one reports its event", async () => {
  for (const at of ["outbox", "roster", "curate"]) {
    const { options, cursors, delays } = locking([1], at);
    const lines = await wait(new Set(), 5, options);
    assert.deepEqual(lines, [{ reason: "merged", key: "merged:new", order: "new", cursor: 8 }], at);
    assert.deepEqual([cursors, delays], [["5", "5"], [10]], at);
  }
});

test("a lock while baselining leaves no cursor", async () => {
  const { options, cursors, delays } = locking([1], "roster");
  assert.deepEqual(await wait(new Set(), undefined, { ...options, heartbeat: 15 }), [{ reason: "heartbeat", cursor: 8 }]);
  assert.deepEqual([cursors, delays], [["0", "0", "8"], [10, 5]]);
});

test("only a complete poll resets the count of locked polls", async () => {
  const apart = locking([1, 2, 4, 5], "curate");
  assert.deepEqual(await wait(new Set(), 8, { ...apart.options, heartbeat: 55 }), [{ reason: "heartbeat", cursor: 8 }]);
  assert.equal(apart.cursors.length, 7);
  const inRow = locking([1, 2, 3]);
  await assert.rejects(wait(new Set(), 8, inRow.options), /database is locked/);
  assert.deepEqual(inRow.delays, [10, 10]);
});

test("a heartbeat or a Codex deadline comes before the third locked poll", async () => {
  const baselining = locking([1, 2, 3]);
  assert.deepEqual(await wait(new Set(), undefined, { ...baselining.options, heartbeat: 20 }), [{ reason: "heartbeat" }]);
  const later = locking([2, 3, 4]);
  assert.deepEqual(await wait(new Set(), undefined, { ...later.options, heartbeat: 30 }),
    [{ reason: "heartbeat", cursor: 8 }]);
  const { options, delays } = locking([1, 2, 3]);
  const lines = await wait(new Set(), 5, { ...options, deadline: 15, graceState: {},
    timedRead: (_timeout: number, ...args: string[]) => options.read(...args) });
  assert.deepEqual(lines, [{ reason: "heartbeat", cursor: 5, graceState: { idle: [], drafts: [] } }]);
  assert.deepEqual(delays, [10, 5]);
});

test("a new invocation starts the count again", async () => {
  const { options } = locking([1, 2, 3, 4, 5]);
  assert.deepEqual(await wait(new Set(), 5, { ...options, heartbeat: 20 }), [{ reason: "heartbeat", cursor: 5 }]);
  const lines = await wait(new Set(), 5, options);
  assert.deepEqual(lines.map((line: { key: string }) => line.key), ["merged:new"]);
});

test("idle and assumption-free drafts survive successive Codex heartbeats", async () => {
  let time = 0;
  let state = {};
  let cursor: number | undefined;
  const read = (_timeout: number, ...args: string[]) => args[0] === "outbox" ? { cursor: 1, events: [] } :
    args[0] === "roster" ? { repos: [{ repo: "/project", orders: [{ order: "idle", state: "open", updatedAt: "u",
      tasks: [], waitsFor: [], queued: false, foreman: null, linePlace: null }] }] } :
      { requests: [{ request: "draft", repo: "/project", state: "drafted", updatedAt: "u",
        entries: [{ kind: "order", order: { assumptions: [] } }] }] };
  for (let i = 0; i < 3; i++) {
    const result = await wait(new Set(), cursor, { repo: "/project", now: () => time,
      delay: async (ms: number) => { time += ms; }, poll: 15_000, longAttempt: 100_000, grace: 60_000,
      heartbeat: 100_000, deadline: 20_000, graceState: state, timedRead: read });
    state = result[0].graceState;
    cursor = result[0].cursor;
    assert.equal(result[0].reason, "heartbeat");
  }
  const result = await wait(new Set(), cursor, { repo: "/project", now: () => time,
    delay: async (ms: number) => { time += ms; }, poll: 15_000, longAttempt: 100_000, grace: 60_000,
    heartbeat: 100_000, deadline: 20_000, graceState: state, timedRead: read });
  assert.deepEqual(result.map((line: { reason: string }) => line.reason), ["idle", "hand-in"]);
});
