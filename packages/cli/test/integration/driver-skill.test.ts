// The churn-driver skill: what it documents, checked against `churn` itself, and its wait helper, installed on its own and
// run against a fake `churn` on a virtual clock.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { statePaths } from "@churn/journal";
import {
  addForemanRun, addMerge, addRuntimeWait, addTask, blockOrder, claimTask, createOrder, createRequest, type Db,
  failRequest, finishAttempt, finishRequest, handIn, holdOrder, openDb, type OwnerAction, recordMergeFailure,
  recordResult, rosterRows, runtimeWaits, setLanding, setLeadWaits, setMerged, setRuntimeWaitLanded, setWorkerHarness,
} from "../../src/db.ts";
import { rosterView, roster as shownRoster } from "../../src/roster.ts";
import { cli, configure, git, HOME, makeRepo, PROJECT_STATE_DIR, repo, root, churn, CHURN_STATE_DIR, until } from "../env.ts";
import { createDriverMcpHandler, driverRequest, readDriverOrder, readDriverRequest } from "../../src/driver-mcp.ts";
import { fakeModel } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { waking, wakesLogged } from "../wait-state.ts";

makeRepo({
  ...foremanFactory(),
  ".factory/workers/curator/worker.md": `---
description: The curator of the test factory.
harness:
  type: pi
  model: fake/fake
---
You are the curator of the test factory.
`,
});
// The foreman of a woken order. With no script it takes no action, so no worker starts.
await fakeModel(CHURN_STATE_DIR!, HOME!);

const skillDir = fileURLToPath(new URL("../../../../skills/churn-driver", import.meta.url));
const skill = readFileSync(join(skillDir, "SKILL.md"), "utf8");

/** The markdown tables of the skill, each as its header and its rows of cells. */
const tables = [...skill.matchAll(/(?:^\|.*\n)+/gm)].map(([block]) => {
  const [header, , ...rows] = block.trim().split("\n").map((line) => line.split("|").slice(1, -1).map((c) => c.trim()));
  return { header: header!, rows };
});
const settings: Record<string, number> = Object.fromEntries(
  tables.find((table) => table.header[0] === "Setting")!.rows.map(([name, value]) => [name, Number(value)]),
);
const setting = (name: string) => settings[`CHURN_DRIVER_${name}_SECONDS`]!;
const polls = (name: string) => setting(name) / setting("POLL");

const installed = join(root, "installed", "churn-driver");
cpSync(skillDir, installed, { recursive: true });
const helper = join(installed, "wait.mjs");

const script = (dir: string, text: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "churn"), `#!/bin/sh\n${text}`, { mode: 0o755 });
};

const bin = join(root, "fake-bin");
// The nth call of a command answers with its nth file, and every later call with the last one.
script(bin, `printf '%s\\n' "$*" >> "$FAKE_DIR/calls"
n=0
[ -e "$FAKE_DIR/$1.n" ] && n=$(cat "$FAKE_DIR/$1.n")
n=$((n + 1))
echo "$n" > "$FAKE_DIR/$1.n"
while [ ! -e "$FAKE_DIR/$1.$n" ] && [ ! -e "$FAKE_DIR/$1.$n.fail" ]; do n=$((n - 1)); done
if [ -e "$FAKE_DIR/$1.$n.fail" ]; then cat "$FAKE_DIR/$1.$n.fail" >&2; exit 1; fi
cat "$FAKE_DIR/$1.$n"
`);

const T0 = Date.parse("2026-01-01T00:00:00Z");
const clock = join(root, "clock.mjs");
writeFileSync(clock, `import { appendFileSync } from "node:fs";
let now = ${T0};
Date.now = () => now;
globalThis.setTimeout = (done, ms) => {
  appendFileSync(process.env.FAKE_DIR + "/delays", ms + "\\n");
  setImmediate(() => { now += ms; done(); });
};
`);

/** An object is printed as JSON, a string as it is, and `fail` goes to stderr with a nonzero exit. */
type Response = string | { fail: string } | Record<string, unknown>;
interface Responses {
  outbox?: Response[];
  roster?: Response[];
  curate?: Response[];
}

const events = (cursor: number, ...ids: string[]) => ({
  events: ids.map((orderId) => ({ seq: cursor, name: "order.changed", at: "t", data: { orderId, repo } })),
  cursor,
});
const roster = (...orders: object[]) => ({ repos: [{ repo, orders }] });
const curate = (...requests: object[]) => ({ requests });

const order = (id: string, extra: object = {}) => ({
  order: id, slug: id, title: id, state: "open", lane: null, reason: null, ownerAction: null, hold: null,
  allowanceHold: null, branch: `churn/${id}`, mergeable: true, queued: false, waitsFor: [], merge: null, linePlace: null,
  mergeFailure: null, unreadReply: false, foreman: null, mergedCommit: null, updatedAt: "u1", tasks: [], ...extra,
});
const dependency = { order: "x", slug: "x", title: "x", state: "open", reason: null };
const running = (startedAt: number) => [
  { state: "running", attempts: [{ attempt: "a1", startedAt: new Date(startedAt).toISOString() }] },
];
/** As `curate list --json --short` shows it: a finished request says little more. */
const request = (id: string, state: string, entries: object[] = [], requestRepo = repo) =>
  state === "handed_in" || state === "discarded"
    ? { request: id, repo: requestRepo, state, origin: "owner", createdAt: "c1", orderIds: ["o"] }
    : {
      request: id, repo: requestRepo, name: basename(requestRepo), text: "t", state, origin: "owner",
      assumeDefaults: false, reason: null, lane: null, createdAt: "c1", updatedAt: "u1", entries,
    };
const draft = (...assumptions: string[]) => ({ kind: "order", order: { assumptions } });

const launch = (env: Record<string, string>, args: string[] = [], cwd = repo, preload: string[] = ["--import", clock]) =>
  spawnSync(process.execPath, [...preload, helper, ...args], {
    cwd, env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000,
  });

/** Runs the helper against the fake `churn`. */
function faked(responses: Responses = {}, { args = [] as string[], env = {} as Record<string, string>, cwd = repo } = {}) {
  const dir = mkdtempSync(join(root, "fake-"));
  const all = { outbox: [events(0)], roster: [roster()], curate: [curate()], ...responses };
  for (const [name, list] of Object.entries(all)) {
    list.forEach((response: Response, i) => {
      const file = join(dir, `${name}.${i + 1}`);
      if (typeof response === "string") writeFileSync(file, response);
      else if ("fail" in response) writeFileSync(`${file}.fail`, response.fail as string);
      // A roster is answered in the short form that the helper asks for.
      else writeFileSync(file, JSON.stringify(name === "roster" ? rosterView(response as any, { short: true }) : response));
    });
  }
  const path = `${bin}${delimiter}${process.env.PATH}`;
  const result = launch({ ...env, PATH: path, FAKE_DIR: dir }, args, cwd);
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { ...result, all, calls: read("calls"), delays: read("delays").map(Number) };
}

/** `faked`, for a run whose polls all complete or end it: checks what every such run asks of `churn`. */
function run(responses?: Responses, options?: Parameters<typeof faked>[1]) {
  const result = faked(responses, options);
  const { all, calls } = result;
  const args = options?.args ?? [];
  const initial = args.includes("--after") ? args[args.indexOf("--after") + 1] : 0;
  const cursor = (poll: number) =>
    poll === 0 ? initial : (all.outbox[Math.min(poll, all.outbox.length) - 1] as { cursor: number }).cursor;
  assert.deepEqual(calls, calls.map((_, i) => [
    `outbox --json --after ${cursor(Math.floor(i / 3))} --repo ${repo}`, "roster --json --short",
    "curate list --json --short",
  ][i % 3]));
  return { ...result, lastCursor: () => cursor(calls.length / 3) };
}

/** The lines, their cursor and the delays of a run that ends well. */
function reported(responses?: Responses, options?: Parameters<typeof run>[1]) {
  const { status, stdout, stderr, calls, delays, lastCursor } = run(responses, options);
  assert.equal(status, 0, stderr);
  assert.equal(calls.length, 3 * (delays.length + 1));
  const lines = stdout.trim().split("\n").map((text) => {
    const { cursor, ...line } = JSON.parse(text);
    assert.equal(cursor, lastCursor(), text);
    return line;
  });
  return { lines, cursor: lastCursor(), delays };
}

const times = (count: number, ms = 15_000) => Array<number>(count).fill(ms);
const heartbeat = { reason: "heartbeat" };
const short = { CHURN_DRIVER_HEARTBEAT_SECONDS: "120" };

test("the first poll prints each reason in full, for this project only", () => {
  const blocked = (id: string, ownerAction: object, extra: object = {}) =>
    order(id, { state: "blocked", ownerAction, ...extra });
  const merge = { askedAt: "m1", doing: "checking", by: "owner" };
  const protect = { kind: "merge", protectedPaths: [".factory/factory.yaml"] };
  const elsewhere = { repo: "/elsewhere", orders: [blocked("x", { kind: "reply" })] };
  const { lines, delays } = reported({
    roster: [{ repos: [elsewhere, ...roster(
      blocked("merging", { kind: "reply" }, { merge }),
      order("held", { hold: { at: "h1", until: "other" } }),
      blocked("reply", { kind: "reply" }),
      blocked("fix", { kind: "fix" }),
      blocked("protected", protect),
      order("long", { tasks: running(T0 - 1_800_000) }),
    ).repos] }],
    curate: [curate(
      request("r1", "asked"),
      request("r2", "drafted", [draft("a guess")]),
      request("r3", "drafted", [{ kind: "feature", feature: {} }]),
      request("r4", "asked", [], "/elsewhere"),
    )],
  });
  const block = (id: string, ownerAction: object) => ({ reason: "blocked", key: `blocked:${id}:u1`, order: id, ownerAction });
  assert.deepEqual(lines, [
    { reason: "merging", key: "merging:merging:m1", order: "merging", doing: "checking", by: "owner" },
    { reason: "held", key: "held:held:h1", order: "held", until: "other" },
    block("reply", { kind: "reply" }),
    block("fix", { kind: "fix" }),
    block("protected", protect),
    { reason: "long-attempt", key: "long-attempt:a1", order: "long", attempt: "a1", startedAt: "2025-12-31T23:30:00.000Z" },
    { reason: "answer", key: "answer:r1:u1", request: "r1" },
    { reason: "hand-in", key: "hand-in:r2:u1", request: "r2" },
    { reason: "hand-in", key: "hand-in:r3:u1", request: "r3" },
  ]);
  assert.deepEqual(delays, []);
});

test("an order idle for the default grace is reported, and what is not this project's or is over is not", () => {
  const { lines, delays } = reported({
    outbox: [events(1, "r1", "r2"), events(1)],
    roster: [{ repos: [{ repo: "/elsewhere", orders: [order("x")] }, ...roster(
      order("quiet"), order("done", { state: "merged" }), order("gone", { state: "cancelled" }),
    ).repos] }],
    curate: [curate(request("r1", "handed_in"), request("r2", "handed_in", [draft("a guess")]))],
  });
  assert.deepEqual(lines, [{ reason: "idle", key: "idle:quiet:u1", order: "quiet", mergeable: true }]);
  assert.deepEqual(delays, times(polls("IDLE_GRACE"), setting("POLL") * 1000));
});

test("an order that waits for something is not idle", () => {
  const { lines } = reported({
    roster: [roster(
      order("waits", { waitsFor: [dependency] }),
      order("queued", { queued: true }),
      order("foreman", { foreman: { askedAt: "f1" } }),
      order("line", { linePlace: 1 }),
      order("running", { tasks: running(T0) }),
    )],
  }, { env: short });
  assert.deepEqual(lines, [heartbeat]);
});

test("an event on an order starts its idle grace again", () => {
  const { lines, delays } = reported({
    outbox: [events(0), events(0), events(1, "quiet"), events(1)],
    roster: [roster(order("quiet"))],
  });
  assert.equal(lines[0].key, "idle:quiet:u1");
  assert.deepEqual(delays, times(6));
});

test("a draft that rests on no guess is reported only if it stays drafted", () => {
  const drafted = curate(request("r1", "drafted", [draft()]));
  const passing = reported({ curate: [drafted, curate(request("r1", "handed_in", [draft()]))] }, { env: short });
  assert.deepEqual(passing.lines, [heartbeat]);
  const staying = reported({ curate: [drafted] });
  assert.deepEqual(staying.lines, [{ reason: "hand-in", key: "hand-in:r1:u1", request: "r1" }]);
  assert.deepEqual(staying.delays, times(4));
});

test("a waiting home patch of this project is reported, and not again once its key is passed", () => {
  const homePatch = { patch: "/home.patch", base: "b", command: "git -C /home apply /home.patch" };
  const patched = (id: string) => order(id, { state: "merged", homePatch });
  const elsewhere = { repo: "/elsewhere", orders: [patched("x")] };
  const both = { repos: [elsewhere, ...roster(patched("p"), order("m", { state: "merged" })).repos] };
  assert.deepEqual(reported({ roster: [both] }).lines, [{ reason: "home-patch", key: "home-patch:p", order: "p" }]);
  assert.deepEqual(reported({ roster: [both] }, { args: ["home-patch:p"], env: short }).lines, [heartbeat]);
});

test("a handled key is not printed again, and a new one for the same order is", () => {
  const blocked = (updatedAt: string) => roster(order("o", { state: "blocked", updatedAt }));
  const { lines, delays } = reported({ roster: [blocked("u1"), blocked("u1"), blocked("u2")] }, { args: ["blocked:o:u1"] });
  assert.deepEqual(lines.map((line) => line.key), ["blocked:o:u2"]);
  assert.deepEqual(delays, times(2));
});

const failed = (id: string, reason: string, updatedAt = "u1", requestRepo = repo) => ({
  ...request(id, "failed", [], requestRepo), reason, updatedAt,
});

test("a failed request of this project is reported with its exact message, once for each version", () => {
  const message = `the curator said "no": it's 100% over; retry (later)?`;
  const first = curate(failed("r1", message), failed("x", "elsewhere", "u1", "/elsewhere"));
  const line = (updatedAt: string) =>
    ({ reason: "request-failed", key: `request-failed:r1:${updatedAt}`, request: "r1", message });
  assert.deepEqual(reported({ curate: [first] }).lines, [line("u1")]);
  const again = reported({ curate: [first] }, { args: ["request-failed:r1:u1"], env: short });
  assert.deepEqual(again.lines, [heartbeat]);
  const later = reported(
    { curate: [first, curate(failed("r1", message, "u2"))] }, { args: ["request-failed:r1:u1"] },
  );
  assert.deepEqual([later.lines, later.delays], [[line("u2")], times(1)]);
});

const reset = "2026-01-01T05:00:00.000Z";
const limit = (extra: object = {}) => ({
  role: "implementer", provider: "claude", window: "session", model: null, usedPercent: 99, readAt: "t1", until: null, ...extra,
});
const limited = (id: string, hold: object = {}, extra: object = {}) =>
  order(id, { queued: true, allowanceHold: limit(hold), ...extra });
const allowance = (key: string, until: string | null, ...orders: string[]) =>
  ({ reason: "allowance-hold", key, until, orders });

test("the orders that one limit holds are one line, whose key is the limit alone", () => {
  const key = "allowance-hold:session::";
  const elsewhere = { repo: "/elsewhere", orders: [limited("x", { window: "weekly_all" })] };
  const two = { repos: [elsewhere, ...roster(limited("a"), limited("b", { usedPercent: 100, readAt: "t2" })).repos] };
  assert.deepEqual(reported({ roster: [two] }).lines, [allowance(key, null, "a", "b")]);
  const changed = roster(limited("c", { usedPercent: 50, readAt: "t3" }));
  assert.deepEqual(reported({ roster: [two, changed] }, { args: [key], env: short }).lines, [heartbeat]);
});

test("another window, model or reset is another key, without spaces", () => {
  const { lines } = reported({
    roster: [roster(
      limited("a"),
      limited("window", { window: "weekly_all" }),
      limited("model", { model: "Claude Opus 4" }),
      limited("reset", { until: reset }),
    )],
  }, { args: ["allowance-hold:session::"] });
  assert.deepEqual(lines, [
    allowance("allowance-hold:weekly_all::", null, "window"),
    allowance("allowance-hold:session:Claude%20Opus%204:", null, "model"),
    allowance(`allowance-hold:session::${reset}`, reset, "reset"),
  ]);
});

test("an allowance hold leaves the order's other reason as it is", () => {
  const { lines } = reported({
    roster: [roster(
      limited("held", {}, { hold: { at: "h1", until: null } }),
      limited("stuck", {}, { state: "blocked", ownerAction: { kind: "reply" } }),
    )],
  });
  assert.deepEqual(lines, [
    { reason: "held", key: "held:held:h1", order: "held", until: null },
    { reason: "blocked", key: "blocked:stuck:u1", order: "stuck", ownerAction: { kind: "reply" } },
    allowance("allowance-hold:session::", null, "held", "stuck"),
  ]);
});

const merges = (cursor: number, ...ids: string[]) => ({
  events: ids.map((id) => ({ seq: cursor, name: "order.merged", at: "t", data: { repo, id, state: "merged" } })),
  cursor,
});
const landed = (id: string) => ({ reason: "merged", key: `merged:${id}`, order: id });

test("with no cursor, what landed before the first poll is not reported", () => {
  const { lines, cursor } = reported({ outbox: [merges(5, "old"), events(5)] }, { env: short });
  assert.deepEqual([lines, cursor], [[heartbeat], 5]);
});

test("a merge during the wait is reported once, and the next wait goes on from its cursor", () => {
  const during = reported({ outbox: [events(3), merges(4, "m"), events(4)] });
  assert.deepEqual([during.lines, during.cursor, during.delays], [[landed("m")], 4, times(1)]);
  const next = reported({ outbox: [events(4)] }, { args: ["--after", "4"], env: short });
  assert.deepEqual([next.lines, next.cursor], [[heartbeat], 4]);
});

test("a merge between two waits is reported by the next one, and not again", () => {
  const between = reported({ outbox: [merges(4, "m"), events(4)] }, { args: ["--after", "3"] });
  assert.deepEqual([between.lines, between.cursor, between.delays], [[landed("m")], 4, []]);
  const next = reported({ outbox: [events(4)] }, { args: ["--after", String(between.cursor)], env: short });
  assert.deepEqual(next.lines, [heartbeat]);
});

test("a cursor of zero reports what the first poll holds", () => {
  const { lines } = reported({ outbox: [merges(2, "m"), events(2)] }, { args: ["--after", "0"] });
  assert.deepEqual(lines, [landed("m")]);
});

test("a handled landing is not printed, and the cursor moves past it", () => {
  const { lines, cursor } = reported(
    { outbox: [merges(4, "m"), events(4)] }, { args: ["--after", "1", "merged:m"], env: short },
  );
  assert.deepEqual([lines, cursor], [[heartbeat], 4]);
});

test("landings come first in event order, with the order that lands a feature but not its slices", () => {
  const featured = {
    repos: [{
      repo,
      orders: [order("s1", { state: "merged" }), order("o", { state: "blocked" })],
      features: [{ order: "land", slices: [{ order: "s1" }] }],
    }],
  };
  const batch = reported({ outbox: [merges(7, "b", "s1", "land", "a")], roster: [featured] }, { args: ["--after", "1"] });
  assert.deepEqual(batch.lines.map((line) => line.key), ["merged:b", "merged:land", "merged:a", "blocked:o:u1"]);
  assert.equal(batch.cursor, 7);
  const slice = reported(
    { outbox: [merges(6, "s1"), events(6)], roster: [featured] }, { args: ["--after", "1", "blocked:o:u1"], env: short },
  );
  assert.deepEqual([slice.lines, slice.cursor], [[heartbeat], 6]);
});

test("by default a heartbeat ends the wait at 30 minutes, and an attempt is long at 30 minutes", () => {
  const source = readFileSync(helper, "utf8");
  const defaults = [...source.matchAll(/seconds\("(\w+)", (\d+)\)/g)].map(([, name, value]) => [name, Number(value)]);
  assert.deepEqual(settings, Object.fromEntries(defaults));
  assert.deepEqual(["POLL", "LONG_ATTEMPT", "IDLE_GRACE", "HEARTBEAT"].map(setting), [15, 1800, 60, 1800]);
  const ms = setting("POLL") * 1000;
  const quiet = reported();
  assert.deepEqual([quiet.lines, quiet.delays], [[heartbeat], times(polls("HEARTBEAT"), ms)]);
  const long = reported({ roster: [roster(order("o", { tasks: running(T0) }))] });
  assert.deepEqual(
    [long.lines.map((line) => line.reason), long.delays],
    [["long-attempt"], times(polls("LONG_ATTEMPT"), ms)],
  );
});

test("each duration can be set", () => {
  const cases: [string, string, object, string, number[]][] = [
    ["CHURN_DRIVER_POLL_SECONDS", "5", order("o"), "idle", times(12, 5000)],
    ["CHURN_DRIVER_LONG_ATTEMPT_SECONDS", "30", order("o", { tasks: running(T0) }), "long-attempt", times(2)],
    ["CHURN_DRIVER_IDLE_GRACE_SECONDS", "30", order("o"), "idle", times(2)],
    ["CHURN_DRIVER_HEARTBEAT_SECONDS", "30", order("o", { waitsFor: [dependency] }), "heartbeat", times(2)],
  ];
  for (const [name, value, waiting, reason, expected] of cases) {
    const { lines, delays } = reported({ roster: [roster(waiting)] }, { env: { [name]: value } });
    assert.deepEqual([lines.map((line) => line.reason), delays], [[reason], expected], name);
  }
});

test("a duration that is not a positive number is refused by name", () => {
  for (const name of ["POLL", "LONG_ATTEMPT", "IDLE_GRACE", "HEARTBEAT"].map((part) => `CHURN_DRIVER_${part}_SECONDS`)) {
    for (const value of ["0", "-1", "soon", ""]) {
      const { status, stdout, stderr, calls } = run({}, { env: { [name]: value } });
      assert.notEqual(status, 0, name);
      assert.match(stderr, new RegExp(name));
      assert.deepEqual([stdout, calls], ["", []]);
    }
  }
});

test("a command that fails or prints no JSON ends the wait with only an error", () => {
  for (const name of ["outbox", "roster", "curate"]) {
    for (const response of [{ fail: `${name} broke` }, { fail: `database is locked\n${name} broke` }, "not json"]) {
      const { status, stdout, stderr, delays } = run({ [name]: [response] });
      assert.notEqual(status, 0, name);
      assert.equal(stdout, "");
      assert.deepEqual(delays, [], name);
      assert.match(stderr, new RegExp(`churn ${name}.* failed`));
      if (typeof response !== "string") assert.match(stderr, new RegExp(response.fail));
    }
  }
});

const lockedRead = { fail: "database is locked\n" };

test("an event after one locked read is reported", () => {
  const { status, stdout, stderr, calls, delays } =
    faked({ outbox: [lockedRead, merges(4, "m")] }, { args: ["--after", "3"] });
  assert.equal(status, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), { ...landed("m"), cursor: 4 });
  const outbox = `outbox --json --after 3 --repo ${repo}`;
  assert.deepEqual(calls, [outbox, outbox, "roster --json --short", "curate list --json --short"]);
  assert.deepEqual(delays, times(1));
});

test("three locked polls end the wait with status 1", () => {
  const { status, stdout, stderr, calls, delays } = faked({ outbox: [lockedRead] });
  assert.deepEqual([status, stdout, calls.length, delays], [1, "", 3, times(2)]);
  assert.match(stderr, /churn outbox.* failed[\s\S]*database is locked/);
});

test("the helper imports only Node's own modules", () => {
  const source = readFileSync(helper, "utf8");
  const imported = [...source.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g)].map((match) => match[1]!);
  assert.ok(imported.length);
  assert.deepEqual(imported.filter((name) => !name.startsWith("node:")), []);
});

test("the helper refuses to run outside a main checkout", () => {
  const plain = mkdtempSync(join(root, "plain-"));
  const worktree = join(root, "worktree");
  git(repo, "worktree", "add", "-q", worktree);
  for (const cwd of [plain, worktree]) {
    const { status, stdout, stderr, calls } = run({}, { cwd });
    assert.notEqual(status, 0);
    assert.match(stderr, /main checkout/);
    assert.deepEqual([stdout, calls], ["", []]);
  }
});

test("the helper reads a blocked order from the real churn", () => {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug: "a", title: "a", goal: "g", direct: true, definitionHash: "h",
  });
  blockOrder(db, orderId, "stuck");
  db.close();
  const real = join(root, "real-bin");
  script(real, `exec "${process.execPath}" "${cli}" "$@"\n`);
  const env = { PATH: `${real}${delimiter}${process.env.PATH}`, CHURN_DRIVER_HEARTBEAT_SECONDS: "1" };
  const { status, stdout, stderr } = launch(env, [], repo, []);
  assert.equal(status, 0, stderr);
  const { key, cursor, ...line } = JSON.parse(stdout);
  assert.ok(Number.isInteger(cursor) && cursor > 0, String(cursor));
  assert.deepEqual(line, { reason: "blocked", order: orderId, ownerAction: { kind: "reply" } });
  assert.ok(key.startsWith(`blocked:${orderId}:`), key);
});

/** The lines of the skill's `sh` blocks, and the code spans outside them. */
const commands = [...skill.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap(([, block]) => block!.trim().split("\n"));
const spans = [...skill.replace(/```sh\n[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)].map(([, span]) => span!);
const churnLines = commands.filter((line) => line.startsWith("churn "));
const words = (command: string) => command.match(/"[^"]*"|<[^>]*>|\S+/g)!;

/** Each line of `churn --help`: its command words, the number of its arguments, and its options and whether they take a value. */
function usageForms() {
  const { status, stdout, stderr } = churn(["--help"]);
  assert.equal(status, 0, stderr);
  return stdout.split("\n").filter((line) => line.startsWith("  churn ")).map((line) => {
    const parts = line.trim().slice("churn ".length).match(/[[\]]|<[^>]*>|[^\s[\]]+/g)!;
    const start = parts.findIndex((part) => !/^[a-z][a-z-]*$/.test(part));
    const names = start < 0 ? parts : parts.slice(0, start);
    const options = new Map<string, { value: boolean; required: boolean }>();
    let positionals = 0;
    // Optional parts nest, so what is required is what no bracket holds.
    let depth = 0;
    for (let i = names.length; i < parts.length; i++) {
      const part = parts[i]!;
      if (part === "[") depth++;
      else if (part === "]") depth--;
      else if (part.startsWith("--")) {
        const value = parts[i + 1]?.startsWith("<") ?? false;
        if (value) i++;
        options.set(part, { value, required: depth === 0 });
      } else if (depth === 0) positionals++;
    }
    return { names, positionals, options };
  });
}

/** Why `churn` would not take the command line in this form, if it would not. */
function misfit({ names, positionals, options }: ReturnType<typeof usageForms>[number], parts: string[]) {
  const given: string[] = [];
  let found = 0;
  for (let i = names.length + 1; i < parts.length; i++) {
    if (!parts[i]!.startsWith("--")) {
      found++;
      continue;
    }
    const option = options.get(parts[i]!);
    if (!option) return `no option ${parts[i]}`;
    given.push(parts[i]!);
    if (option.value && (!parts[++i] || parts[i]!.startsWith("--"))) return "an option lacks its value";
  }
  if (found !== positionals) return `${found} arguments, not ${positionals}`;
  const lacking = [...options].filter(([flag, { required }]) => required && !given.includes(flag));
  if (lacking.length) return `lacks ${lacking.map(([flag]) => flag).join(", ")}`;
}

test("the skill is named after its directory, and documents commands as churn takes them", () => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)![1]!;
  assert.equal(/^name: (.+)$/m.exec(front)![1], basename(skillDir));
  assert.match(front, /^description: \S/m);

  const forms = usageForms();
  const formsOf = (parts: string[]) => {
    const found = forms.filter((form) => form.names.every((name, i) => parts[i + 1] === name));
    assert.ok(found.length, `churn has no command ${parts.join(" ")}`);
    return found;
  };
  const documented = new Set<string>();
  for (const line of churnLines) {
    const parts = words(line);
    const candidates = formsOf(parts);
    const form = candidates.find((form) => !misfit(form, parts));
    assert.ok(form, `${line}: ${candidates.map((form) => misfit(form, parts)).join("; ")}`);
    documented.add(form.names.join(" "));
  }
  for (const span of spans.filter((span) => span.startsWith("churn "))) {
    const parts = words(span);
    const flags = parts.filter((part) => part.startsWith("--"));
    assert.ok(formsOf(parts).some(({ options }) => flags.every((flag) => options.has(flag))), span);
  }
  assert.deepEqual(
    formsOf(["churn", "driver-floor"]).map(({ positionals, options }) => [positionals, Object.fromEntries(options)]),
    [[0, {
      "--repo": { value: true, required: true },
      "--json": { value: false, required: true },
      "--details": { value: false, required: false },
      "--after": { value: true, required: false },
    }]],
  );
  const flags = new Set(forms.flatMap((form) => [...form.options.keys()]));
  for (const [flag] of skill.matchAll(/--[a-z][a-z-]*/g)) assert.ok(flags.has(flag), `no command has ${flag}`);
  const required = [
    "curate new", "curate answer", "curate hand-in", "curate list", "roster", "outbox", "say", "merge", "hold", "release",
    "cancel", "retire-task", "wake", "reconcile", "factories", "curate discard", "driver-floor",
  ];
  assert.deepEqual(required.filter((name) => !documented.has(name)), []);
  const cancelLines = churnLines.filter((line) => line.startsWith("churn cancel "));
  assert.deepEqual([...new Set(cancelLines.map((line) => words(line).includes("--yes")))].sort(), [false, true]);
  const curateNewLines = churnLines.filter((line) => line.startsWith("churn curate new "));
  assert.deepEqual([...new Set(curateNewLines.map((line) => words(line).includes("--external")))].sort(), [false, true]);
});

test("churn takes each documented command line", () => {
  const file = join(root, "words.txt");
  writeFileSync(file, "words");
  const values: Record<string, string> = {
    "<order id>": "t/missing", "<other order id>": "t/other", "<request id>": "missing", "<task number>": "1",
    "<file>": file, "<path>": repo, "<repo>": repo, "<key>": "dispatch", "<seq>": "0", '"<reason>"': "because",
    "<timestamp>": "2026-01-01T00:00:00Z",
  };
  for (const line of churnLines) {
    const args = words(line).slice(1).map((word) => values[word] ?? word);
    assert.ok(!args.some((arg) => arg.includes("<")), `${line}: an unknown placeholder`);
    // A request that is made gets a curator that fails at once.
    const { signal, stderr } = churn(args, { CHURN_PI: "/usr/bin/false" });
    assert.equal(signal, null, line);
    assert.doesNotMatch(stderr, /^usage:|Unknown option|Unexpected argument|argument missing|argument is ambiguous/m, line);
  }
});

const printed = (args: string[], env: Record<string, string> = {}) => {
  const { status, stdout, stderr } = churn(args, env);
  assert.equal(status, 0, stderr);
  return JSON.parse(stdout);
};

/**
 * Two orders that landed three days ago, one after the other, each with a note of its review, in a state and a config of
 * their own.
 */
function landings(name: string) {
  const dir = join(root, name);
  const env = { CHURN_STATE_DIR: join(dir, "state"), CHURN_CONFIG_DIR: join(dir, "config") };
  mkdirSync(env.CHURN_CONFIG_DIR, { recursive: true });
  writeFileSync(join(env.CHURN_CONFIG_DIR, "config.yaml"), JSON.stringify({
    factories: [{ path: repo }], accounts: { personal: {} },
  }));
  const db = openDb(statePaths({ ...process.env, ...env }, "t").db);
  const ago = Date.now() - 3 * 86_400_000;
  const [first, second] = ["first", "second"].map((slug, i) => {
    const made = createOrder(db, {
      factory: "t", repo, slug: `${name}-${slug}`, title: slug, goal: "g", direct: true, definitionHash: "h",
    });
    const attempt = claim(db, made);
    recordResult(db, attempt, {
      result: "reported", outcome: "approve", summary: "s", changedLines: 0, endedAt: new Date(ago).toISOString(),
      findings: [{ id: "n", file: "a.ts", startLine: 1, endLine: 2, kind: "other", required: false, state: "open",
        text: `note of ${slug}` }],
    });
    finishAttempt(db, attempt, true, undefined, "change");
    setMerged(db, made.orderId, `c-${slug}`);
    db.prepare("UPDATE outbox SET at = ? WHERE name = 'order.merged' AND json_extract(data, '$.id') = ?")
      .run(new Date(ago + i * 60_000).toISOString(), made.orderId);
    return made.orderId;
  });
  db.close();
  return { env, first: first!, second: second! };
}

/** What the skill reads of a landing: the time of its event in the outbox after `after`, and the recap from then. */
function landingRead(env: Record<string, string>, orderId: string, after: number) {
  const outbox = printed(["outbox", "--json", "--after", String(after), "--repo", repo], env);
  const event = outbox.events.find((found: any) => found.name === "order.merged" && found.data.id === orderId);
  assert.ok(event, `no merge of ${orderId} after ${after}`);
  const recap = printed(["recap", "--repo", repo, "--since", event.at, "--json"], env);
  return { at: event.at as string, cursor: outbox.cursor as number, recap };
}

const notesOf = (recap: any, orderId: string) =>
  recap.reviewerNotes.items.filter((note: any) => note.landing === orderId).map((note: any) => note.text);

test("the merged row's recap selects the notes of the landed order, handled late", () => {
  const { env, first, second } = landings("late");
  const { recap } = landingRead(env, first, 0);
  assert.deepEqual(notesOf(recap, first), ["note of first"]);
  assert.deepEqual(notesOf(recap, second), ["note of second"]);
  assert.deepEqual(recap.reviewerNotes.gaps, []);
});

test("the merged event is found again from cursor 0", () => {
  const { env, first } = landings("lost");
  const { at, cursor } = landingRead(env, first, 0);
  assert.deepEqual(printed(["outbox", "--json", "--after", String(cursor), "--repo", repo], env).events, []);
  assert.equal(landingRead(env, first, 0).at, at);
});

/** Adds the order's first task and claims it. Returns the attempt. */
function claim(db: Db, { orderId, eventId }: { orderId: string; eventId: string }) {
  addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
  const claimed = claimTask(db, {
    orderId, n: 1, eventId, starterPid: process.pid, attempts: 1, workers: 100,
    minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
  });
  assert.ok("attemptId" in claimed, JSON.stringify(claimed));
  return claimed.attemptId;
}

/**
 * A roster of seeded rows, which together have each state that the roster's documented fields tell apart: as the short
 * roster shows them, and each order's own record.
 */
function rosterSample() {
  const db = openDb(join(root, "roster.sqlite"));
  const make = (slug: string, dependsOn: string[] = [], of = "/repo", lane?: string) => createOrder(db, {
    factory: "t", repo: of, slug, title: slug, goal: "g", direct: true, definitionHash: "h", dependsOn, lane,
  });
  const passed = (orderId: string) => {
    addTask(db, orderId, { role: "implementer", brief: "b", checks: [] });
    db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(orderId);
  };
  const { orderId: waiting } = make("other", [], "/other");
  addRuntimeWait(db, { repo: "/other", orderId: waiting, target: "main", commit: "c", reason: "r" });
  setRuntimeWaitLanded(db, "/other", "c");
  db.prepare("UPDATE attempts SET harness = 'codex' WHERE attempt_id = ?").run(claim(db, make("running")));
  const reported = claim(db, make("reported"));
  const endedAt = new Date().toISOString();
  recordResult(db, reported, { result: "reported", outcome: "done", summary: "s", changedLines: 1, endedAt });
  const target = make("target", [], "/repo", "docs").orderId;
  make("required", [target]);
  const lead = make("lead").orderId;
  setLeadWaits(db, "/repo", [{ order: lead, waitsFor: [target], reason: "same files" }]);
  holdOrder(db, make("held").orderId, "ann");
  holdOrder(db, make("held-until").orderId, "ann", target);
  const protect = make("protected").orderId;
  blockOrder(db, protect, "stuck", { action: { kind: "merge", protectedPaths: ["p"] } });
  const merging = make("merging").orderId;
  passed(merging);
  // A merge of this process is not shown, and one of a dead process is not under way.
  assert.equal(addMerge(db, merging, "owner", () => process.ppid), undefined);
  recordMergeFailure(db, make("failed").orderId, { cause: "conflict" } as any, 2);
  addForemanRun(db, make("foreman").orderId);
  setMerged(db, make("merged").orderId, "1234567890");

  const request = createRequest(db, { repo: "/repo", text: "a feature" });
  finishRequest(db, request, { kind: "feature", feature: {} } as any);
  const slice = (id: string) =>
    ({ id, title: id, slug: id, goal: "g", after: [], kind: "feat", need: "n", files: [] });
  const landing = { title: "Land", slug: "land", goal: "g", brief: "b", role: "tester", checks: [], files: [] };
  const [first] = handIn(db, request, { id: "t", hash: "h" }, () => [slice("s1"), slice("s2")], () =>
    ({ title: "F", target: "churn-feature/f", brief: { need: "n" } as any, landing }));
  setLanding(db, first!.orderId, "abcdef1234");
  setMerged(db, first!.orderId, "abcdef1234");
  setWorkerHarness(db, "/repo", "codex");

  const rows = rosterRows(db);
  // `addAllowanceHolds` sets `harnessWait` from a factory, and `addHomePatches` sets `homePatch` from a home. This
  // sample has neither.
  Object.assign(rows.find((row: any) => row.slug === "held")!, { harnessWait: "why" });
  Object.assign(rows.find((row: any) => row.slug === "merged")!, {
    homePatch: { patch: "/home.patch", base: "b", command: "git -C /home apply --index /home.patch" },
  });
  const found = shownRoster(rows, runtimeWaits(db));
  db.close();
  const viewed = (options: Parameters<typeof rosterView>[1]) => JSON.parse(JSON.stringify(rosterView(found, options)));
  return {
    short: viewed({ short: true }),
    orders: found.repos.flatMap(({ orders }) => orders).map((record: any) => viewed({ order: record.order })),
  };
}

const draftOrder = {
  title: "One order", kind: "fix", need: "n", evidence: [], outcome: [], acceptance: [],
  scope: { change: ["a"], add: [], leave: [] }, decisions: { follows: [], needs_adr: null },
  assumptions: [{ field: "scope.add", kind: "internal", text: "a guess" }], decided: [],
};

const projectDb = <T>(use: (db: Db) => T) => {
  const db = openDb(join(PROJECT_STATE_DIR, "churn.sqlite"));
  try {
    return use(db);
  } finally {
    db.close();
  }
};

/** Until the order is blocked and no wake of it is left, so that none writes into a removed directory. */
const blocked = (orderId: string) =>
  until(
    () =>
      projectDb((db) => db.prepare("SELECT state FROM orders WHERE order_id = ?").get(orderId)!.state === "blocked") &&
      !waking(orderId),
    `${orderId} to be blocked`,
  );

/**
 * The compact floor and the single requests of records that no live command acts on: they have a state, a config and a
 * home of their own, so that their fake merge, foreman run and lanes reach nothing else.
 */
function recordedSamples(): Record<string, object[]> {
  const dir = join(root, "recorded");
  const env = { CHURN_STATE_DIR: join(dir, "state"), CHURN_CONFIG_DIR: join(dir, "config") };
  const home = join(dir, "home");
  mkdirSync(join(home, ".factory"), { recursive: true });
  mkdirSync(env.CHURN_CONFIG_DIR);
  writeFileSync(join(home, ".factory/factory.yaml"), "x-churn: { id: floor, account: personal }\n");
  git(home, "init", "-q", "-b", "main");
  git(home, "add", ".");
  git(
    home, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "factory",
  );
  const commit = git(home, "rev-parse", "HEAD");
  writeFileSync(join(env.CHURN_CONFIG_DIR, "config.yaml"), JSON.stringify({
    factories: [{ path: repo, home: { path: home, commit } }], accounts: { personal: {} },
  }));

  const db = openDb(statePaths({ ...process.env, ...env }, "floor").db);
  const order = (slug: string, extra: { homeCommit?: string; homePatch?: boolean } = {}) => createOrder(db, {
    factory: "floor", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra,
  });
  blockOrder(db, order("protected").orderId, "stuck", { action: { kind: "merge", protectedPaths: ["p"] } });
  holdOrder(db, order("held").orderId, "ann");
  claim(db, order("claimed"));
  // Claiming always adds an attempt, so a running task without one is seeded as such.
  const unclaimed = order("unclaimed").orderId;
  addTask(db, unclaimed, { role: "implementer", brief: "b", checks: [] });
  db.prepare("UPDATE tasks SET state = 'running' WHERE order_id = ?").run(unclaimed);
  addForemanRun(db, order("foreman").orderId);
  const merging = order("merging").orderId;
  addTask(db, merging, { role: "implementer", brief: "b", checks: [] });
  db.prepare("UPDATE tasks SET state = 'passed' WHERE order_id = ?").run(merging);
  // This process lives while `churn` reads, and is not the process that reads.
  assert.equal(addMerge(db, merging, "owner", () => process.pid), undefined);
  const patched = order("patched", { homeCommit: commit, homePatch: true }).orderId;
  setMerged(db, patched, null);
  db.prepare("UPDATE home_patches SET patch_path = ? WHERE order_id = ?").run(join(dir, "home.patch"), patched);

  const request = (end: (id: string) => void, origin?: "external") => {
    const id = createRequest(db, { repo, text: "t", origin });
    end(id);
    return id;
  };
  const drafted = (id: string, draft: object = draftOrder) =>
    finishRequest(db, id, { kind: "order", order: draft } as any);
  const questions = [{ field: "name", question: "Which?", options: ["a"], default: "a", blocks: true }];
  const requests = [
    request((id) => finishRequest(db, id, { kind: "questions", questions } as any)),
    request((id) => drafted(id, { ...draftOrder, lane: "docs", lane_reason: "words only" }), "external"),
    request((id) => finishRequest(db, id, { kind: "feature", feature: { title: "F", assumptions: ["a guess"] } } as any)),
    request((id) => failRequest(db, id, "overloaded")),
    request((id) => {
      drafted(id);
      handIn(db, id, { id: "floor", hash: "h", lane: "docs" }, () => [
        { id: "handed", title: "handed", slug: "handed", goal: "g", after: [], kind: "fix", need: "n", files: [] },
      ]);
    }),
  ];
  db.close();

  return {
    "churn driver-floor --repo <repo> --json": [printed(["driver-floor", "--repo", repo, "--json"], env)],
    "churn curate list --json --request <request id>": requests.map((id) =>
      printed(["curate", "list", "--json", "--request", id], env)),
  };
}

/**
 * What each command with a table of fields prints, by the command in the table's header. `asked` and `blockedOrder` are
 * a live request and order that stay so, for the reads of the MCP tools.
 */
async function samples() {
  configure(`factories:\n  - path: ${repo}\n`);
  const file = join(root, "sample.txt");
  writeFileSync(file, "words");
  const made = projectDb((db) => {
    const request = (end: (id: string) => void) => {
      const id = createRequest(db, { repo, text: "t" });
      end(id);
      return id;
    };
    const questions = [{ field: "name", question: "Which?", options: ["a"], default: "a", blocks: true }];
    const asked = request((id) => finishRequest(db, id, { kind: "questions", questions } as any));
    request((id) => finishRequest(db, id, { kind: "feature", feature: { assumptions: ["a guess"] } } as any));
    request((id) => failRequest(db, id, "overloaded"));
    const drafted = request((id) => finishRequest(db, id, { kind: "order", order: draftOrder } as any));

    const order = (slug: string, dependsOn: string[] = []) => createOrder(db, {
      factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", dependsOn,
    });
    // An attempt, for the events that name their order.
    const worked = order("worked");
    addTask(db, worked.orderId, { role: "implementer", brief: "b", checks: [] });
    const claimed = claimTask(db, {
      orderId: worked.orderId, n: 1, eventId: worked.eventId, starterPid: process.pid, attempts: 1, workers: 100,
      minutes: { implementer: 1 }, lastRunDir: () => 0, runDir: (id) => join(root, id),
    });
    assert.ok("attemptId" in claimed, JSON.stringify(claimed));
    finishAttempt(db, claimed.attemptId, true);
    blockOrder(db, worked.orderId, "stuck");

    // Cancelling `ended` leaves `dependent` waiting, and lets `woken` go on. `lifted` waits for the lead until its release.
    const ended = order("ended").orderId;
    const open = order("open").orderId;
    blockOrder(db, open, "stuck");
    const dependent = order("dependent", [ended, open]).orderId;
    const woken = order("woken").orderId;
    const lifted = order("lifted").orderId;
    setLeadWaits(db, repo, [
      { order: woken, waitsFor: [ended], reason: "same files" },
      { order: lifted, waitsFor: [open], reason: "same files" },
    ]);
    const sliced = createRequest(db, { repo, text: "a feature to cancel" });
    finishRequest(db, sliced, { kind: "feature", feature: {} } as any);
    const part = (id: string) => ({ id, title: id, slug: id, goal: "g", after: [], kind: "feat", need: "n", files: [] });
    const landing = { title: "Cut", slug: "cut-land", goal: "g", brief: "b", role: "tester", checks: [], files: [] };
    const [slice] = handIn(db, sliced, { id: "t", hash: "h" }, () => [part("cut-s1")], () =>
      ({ title: "Cut", target: "churn-feature/cut", brief: { need: "n" } as any, landing }));
    return { asked, drafted, ended, open, dependent, woken, lifted, slice: slice!.orderId };
  });

  const curateNew = printed(["curate", "new", "--text-file", file, "--key", "sample"], { CHURN_PI: "/usr/bin/false" });
  const externalNew = printed(["curate", "new", "--external", "--text-file", file, "--repo", repo, "--key", "external"], {
    CHURN_PI: "/usr/bin/false",
  });
  const handedIn = printed(["curate", "hand-in", made.drafted]);
  await blocked(handedIn.orders[0].order);
  const hold = printed(["hold", made.dependent, "--until", made.open]);
  const wakes = wakesLogged(made.dependent);
  const wake = printed(["wake", made.dependent]);
  await until(() => wakesLogged(made.dependent) > wakes && !waking(made.dependent), "the wake to end");
  const cancel = printed(["cancel", made.ended]);
  await blocked(made.woken);
  const cancelledFeature = printed(["cancel", made.slice, "--yes"]);
  // A timed hold with a cancelled prerequisite, then no hold, then an indefinite hold with a lead's wait.
  const released = [printed(["release", made.dependent]), printed(["release", made.dependent])];
  printed(["hold", made.lifted]);
  released.push(printed(["release", made.lifted]));
  await blocked(made.lifted);

  const helped = (responses: Responses, options?: Parameters<typeof run>[1]) => {
    const { lines, cursor } = reported(responses, options);
    return lines.map((line) => ({ ...line, cursor }));
  };
  const waited = [
    ...helped({ roster: [roster(order("o", { state: "blocked" }))], curate: [curate(request("r", "asked"))] }),
    // A failed request, and two allowance limits: one with a reset, and one whose reset is unknown.
    ...helped({
      roster: [roster(limited("a", { until: reset }), limited("b"))],
      curate: [curate(failed("f", "overloaded"))],
    }),
    ...helped({}, { env: short }),
  ];
  const rosters = rosterSample();
  const landed = landings("sample");
  const printedBy: Record<string, object[]> = {
    ...recordedSamples(),
    "churn factories --json": [printed(["factories", "--json"])],
    "churn curate new": [curateNew, externalNew],
    "churn curate list --json --short": [printed(["curate", "list", "--json", "--short"])],
    "churn curate hand-in": [handedIn],
    "churn roster --json --short": [rosters.short],
    "churn roster --json --order <order id>": rosters.orders,
    "churn hold": [hold],
    "churn release": released,
    "churn cancel": [cancel, cancelledFeature],
    "churn wake": [wake],
    "churn outbox --json": [printed(["outbox", "--json", "--after", "0", "--repo", repo])],
    "churn recap --repo <path> --since <timestamp> --json": [landingRead(landed.env, landed.first, 0).recap],
    "node ~/.claude/skills/churn-driver/wait.mjs": waited,
  };
  return { printedBy, asked: made.asked, blockedOrder: made.open };
}

/** The values at a documented path, with `undefined` where an object lacks it. */
function at(value: any, [segment, ...rest]: string[]): unknown[] {
  if (segment === undefined) return [value];
  const name = segment.replace("[]", "");
  if (value === null || typeof value !== "object" || !(name in value)) return [undefined];
  const next = value[name];
  if (!segment.endsWith("[]")) return at(next, rest);
  return Array.isArray(next) ? next.flatMap((item) => at(item, rest)) : [undefined];
}

test("each documented field is printed, and is null or absent where the skill says so", async () => {
  const { printedBy, asked, blockedOrder } = await samples();
  // The wait tests' fixtures have the keys of the rows that `churn` prints.
  const keys = (row: object) => Object.keys(row).sort();
  const [shortRoster] = printedBy["churn roster --json --short"] as any[];
  const target = shortRoster.repos.flatMap((group: any) => group.orders).find((row: any) => row.slug === "target");
  assert.equal(target.state, "open");
  assert.deepEqual(keys(order("o")), keys(target));
  const [shortList] = printedBy["churn curate list --json --short"] as any[];
  for (const state of ["asked", "handed_in"]) {
    assert.deepEqual(keys(request("r", state)), keys(shortList.requests.find((row: any) => row.state === state)), state);
  }
  const paths: string[] = [];
  for (const command of ["churn driver-floor --repo <repo> --json", "churn curate list --json --short"]) {
    const { rows } = tables.find(({ header }) => header[0] === `Field of \`${command}\``)!;
    const origins = rows.find(([path]) => path === "requests[].origin")![1]!;
    assert.deepEqual(
      [...new Set(printedBy[command]!.flatMap((output) => at(output, ["requests[]", "origin"])))].sort(),
      [...origins.matchAll(/`(\w+)`/g)].map(([, value]) => value!).sort(),
      command,
    );
  }
  for (const { header, rows } of tables) {
    const command = /^Field of `(.+)`$/.exec(header[0]!)?.[1];
    if (!command) continue;
    const sample = printedBy[command];
    assert.ok(sample, `no sample of ${command}`);
    for (const [path, meaning] of rows) {
      paths.push(path!);
      const found = sample.flatMap((output) => at(output, path!.split(".")));
      const what = `${command}: ${path}`;
      assert.ok(found.some((value) => value !== undefined), `${what} is never printed`);
      if (meaning!.includes("`null`")) {
        assert.ok(found.includes(null), `${what} is never null`);
        assert.ok(found.some((value) => value !== undefined && value !== null), `${what} is always null`);
      }
      if (meaning!.includes("May be absent")) assert.ok(found.includes(undefined), `${what} is never absent`);
    }
  }
  const references = spans.filter((span) =>
    /^[a-z]\w*(\[\])?(\.\w+(\[\])?)+$|^[a-z]+[A-Z]\w*$/.test(span) && !/\.(mjs|md|ts|js|json|yaml|sqlite)$/.test(span));
  assert.ok(references.length);
  // The prose also names fields of what the project MCP tools answer, which have no table.
  const refused = await createDriverMcpHandler({} as any)(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "relay", arguments: { operation: "merge", key: "k" } },
  }));
  const answered = [
    driverRequest(repo, readDriverRequest(asked), false),
    readDriverOrder(repo, blockedOrder, false),
    JSON.parse(refused!).result,
  ];
  // An array is named by its key alone too.
  const documented = paths.flatMap((path) => [path, path.replace(/\[\]$/, "")]);
  const unresolved = references.filter((span) =>
    !documented.some((path) => path === span || path.endsWith(`.${span}`)) &&
    !answered.some((output) => at(output, span.split(".")).some((value) => value !== undefined)));
  assert.deepEqual(unresolved, []);
});

test("the skill explains each kind of owner action", () => {
  // The compiler asks for every kind here.
  const kinds: Record<OwnerAction["kind"], true> = { reply: true, release: true, fix: true, merge: true };
  for (const kind of Object.keys(kinds)) assert.match(skill, new RegExp(`If it is \`${kind}\``));
});
