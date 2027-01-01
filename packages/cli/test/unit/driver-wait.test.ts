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
