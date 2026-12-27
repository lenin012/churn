// The sf-driver skill's wait helper, installed on its own and run against a fake `sf` on a virtual clock.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { blockOrder, createOrder, openDb } from "../src/db.ts";
import { cli, git, makeRepo, PROJECT_STATE_DIR, repo, root } from "./env.ts";
import { foremanFactory } from "./foreman-factory.ts";

makeRepo(foremanFactory());

const installed = join(root, "installed", "sf-driver");
cpSync(fileURLToPath(new URL("../../../skills/sf-driver", import.meta.url)), installed, { recursive: true });
const helper = join(installed, "wait.mjs");

const script = (dir: string, text: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sf"), `#!/bin/sh\n${text}`, { mode: 0o755 });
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
  order: id, state: "open", ownerAction: null, hold: null, merge: null, waitsFor: [], queued: null, foreman: null,
  linePlace: null, mergeable: true, updatedAt: "u1", tasks: [], ...extra,
});
const running = (startedAt: number) => [
  { state: "running", attempts: [{ attempt: "a1", startedAt: new Date(startedAt).toISOString() }] },
];
const request = (id: string, state: string, entries: object[] = [], requestRepo = repo) => ({
  request: id, repo: requestRepo, state, updatedAt: "u1", entries,
});
const draft = (...assumptions: string[]) => ({ kind: "order", order: { assumptions } });

const launch = (env: Record<string, string>, args: string[] = [], cwd = repo, preload: string[] = ["--import", clock]) =>
  spawnSync(process.execPath, [...preload, helper, ...args], {
    cwd, env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000,
  });

/** Runs the helper against the fake `sf`, and checks what every run asks of it. */
function run(responses: Responses = {}, { args = [] as string[], env = {} as Record<string, string>, cwd = repo } = {}) {
  const dir = mkdtempSync(join(root, "fake-"));
  const all = { outbox: [events(0)], roster: [roster()], curate: [curate()], ...responses };
  for (const [name, list] of Object.entries(all)) {
    list.forEach((response: Response, i) => {
      const file = join(dir, `${name}.${i + 1}`);
      if (typeof response === "string") writeFileSync(file, response);
      else if ("fail" in response) writeFileSync(`${file}.fail`, response.fail as string);
      else writeFileSync(file, JSON.stringify(response));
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
  const calls = read("calls");
  const cursor = (poll: number) =>
    poll === 0 ? 0 : (all.outbox[Math.min(poll, all.outbox.length) - 1] as { cursor: number }).cursor;
  assert.deepEqual(calls, calls.map((_, i) => [
    `outbox --json --after ${cursor(Math.floor(i / 3))} --repo ${repo}`, "roster --json", "curate list --json",
  ][i % 3]));
  return { ...result, calls, delays: read("delays").map(Number) };
}

/** The lines and delays of a run that ends well. */
function reported(responses?: Responses, options?: Parameters<typeof run>[1]) {
  const { status, stdout, stderr, calls, delays } = run(responses, options);
  assert.equal(status, 0, stderr);
  assert.equal(calls.length, 3 * (delays.length + 1));
  return { lines: stdout.trim().split("\n").map((line) => JSON.parse(line)), delays };
}

const times = (count: number, ms = 15_000) => Array<number>(count).fill(ms);
const heartbeat = { reason: "heartbeat" };
const short = { SF_DRIVER_HEARTBEAT_SECONDS: "120" };

test("the first poll prints each reason in full, for this project only", () => {
  const blocked = (id: string, ownerAction: object, extra: object = {}) =>
    order(id, { state: "blocked", ownerAction, ...extra });
  const merge = { askedAt: "m1", doing: "checks", by: "ann" };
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
    { reason: "merging", key: "merging:merging:m1", order: "merging", doing: "checks", by: "ann" },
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
  assert.deepEqual(delays, times(4));
});

test("an order that waits for something is not idle", () => {
  const { lines } = reported({
    roster: [roster(
      order("waits", { waitsFor: ["x"] }),
      order("queued", { queued: { role: "implementer" } }),
      order("foreman", { foreman: "working" }),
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

test("a handled key is not printed again, and a new one for the same order is", () => {
  const blocked = (updatedAt: string) => roster(order("o", { state: "blocked", updatedAt }));
  const { lines, delays } = reported({ roster: [blocked("u1"), blocked("u1"), blocked("u2")] }, { args: ["blocked:o:u1"] });
  assert.deepEqual(lines.map((line) => line.key), ["blocked:o:u2"]);
  assert.deepEqual(delays, times(2));
});

test("by default a heartbeat ends the wait at 30 minutes, and an attempt is long at 30 minutes", () => {
  const quiet = reported();
  assert.deepEqual([quiet.lines, quiet.delays], [[heartbeat], times(120)]);
  const long = reported({ roster: [roster(order("o", { tasks: running(T0) }))] });
  assert.deepEqual([long.lines.map((line) => line.reason), long.delays], [["long-attempt"], times(120)]);
});

test("each duration can be set", () => {
  const cases: [string, string, object, string, number[]][] = [
    ["SF_DRIVER_POLL_SECONDS", "5", order("o"), "idle", times(12, 5000)],
    ["SF_DRIVER_LONG_ATTEMPT_SECONDS", "30", order("o", { tasks: running(T0) }), "long-attempt", times(2)],
    ["SF_DRIVER_IDLE_GRACE_SECONDS", "30", order("o"), "idle", times(2)],
    ["SF_DRIVER_HEARTBEAT_SECONDS", "30", order("o", { waitsFor: ["x"] }), "heartbeat", times(2)],
  ];
  for (const [name, value, waiting, reason, expected] of cases) {
    const { lines, delays } = reported({ roster: [roster(waiting)] }, { env: { [name]: value } });
    assert.deepEqual([lines.map((line) => line.reason), delays], [[reason], expected], name);
  }
});

test("a duration that is not a positive number is refused by name", () => {
  for (const name of ["POLL", "LONG_ATTEMPT", "IDLE_GRACE", "HEARTBEAT"].map((part) => `SF_DRIVER_${part}_SECONDS`)) {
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
    for (const response of [{ fail: `${name} broke` }, "not json"]) {
      const { status, stdout, stderr } = run({ [name]: [response] });
      assert.notEqual(status, 0, name);
      assert.equal(stdout, "");
      assert.match(stderr, new RegExp(`sf ${name}.* failed`));
      if (typeof response !== "string") assert.match(stderr, new RegExp(response.fail));
    }
  }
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

test("the helper reads a blocked order from the real sf", () => {
  mkdirSync(PROJECT_STATE_DIR, { recursive: true });
  const db = openDb(join(PROJECT_STATE_DIR, "sf.sqlite"));
  const { orderId } = createOrder(db, {
    factory: "t", repo, slug: "a", title: "a", goal: "g", direct: true, definitionHash: "h",
  });
  blockOrder(db, orderId, "stuck");
  db.close();
  const real = join(root, "real-bin");
  script(real, `exec "${process.execPath}" "${cli}" "$@"\n`);
  const env = { PATH: `${real}${delimiter}${process.env.PATH}`, SF_DRIVER_HEARTBEAT_SECONDS: "1" };
  const { status, stdout, stderr } = launch(env, [], repo, []);
  assert.equal(status, 0, stderr);
  const { key, ...line } = JSON.parse(stdout);
  assert.deepEqual(line, { reason: "blocked", order: orderId, ownerAction: { kind: "reply" } });
  assert.ok(key.startsWith(`blocked:${orderId}:`), key);
});
