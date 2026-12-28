// The owner console's recovery of its inbox (ADR 0075): the monitor over scripted floors, and its life inside Pi with
// a stand-in. No `churn` runs and no model is called.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, root, until } from "../env.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { attach, type Context, type Pi, type Provider } from "../../assets/owner-console/attach.ts";
import { type Binding, fingerprint } from "../../assets/owner-console/binding.ts";
import type { Floor } from "../../assets/owner-console/client.ts";
import { monitor } from "../../assets/owner-console/monitor.ts";

type Event = Floor["outbox"]["events"][number];

const floor = (parts: Partial<Floor> = {}, outbox: Partial<Floor["outbox"]> = {}): Floor => ({
  repo: "/r", readAt: "now", requests: [], orders: [], homePatches: [],
  outbox: { store: "a", cursor: 0, events: [], more: false, reset: false, ...outbox },
  ...parts,
});

const asked = (revision: string): Floor["requests"][number] => ({
  request: "request-1", state: "asked", origin: "owner", reason: null, text: "Which answer?",
  createdAt: "t0", updatedAt: "t0", revision,
});

const order = (status: string, cause: string | null, updatedAt = "t1") => (
  { order: status, title: `An order that is ${status}`, status, cause, updatedAt }
);

const event = (seq: number, name = "attempt.started", id = `id-${seq}`): Event => (
  { seq, name, at: "t", data: { id, state: "x" } }
);

/** A terminal whose floor the test scripts. */
function terminal(file = join(mkdtempSync(join(root, "monitor-")), "t.json")) {
  const answers: (Floor | Error)[] = [];
  const reads: (number | undefined)[] = [];
  const notices: string[] = [];
  let lines: string[] = [];
  const fail = { notify: false };
  let current = floor();
  const watch = monitor({
    file,
    async read(after) {
      reads.push(after);
      const next = answers.shift() ?? current;
      if (next instanceof Error) throw next;
      return (current = next);
    },
    notify(message) {
      if (fail.notify) throw new Error("interrupted");
      notices.push(message);
    },
    draw: (drawn, extra) => void (lines = drawn instanceof Error ? [drawn.message] : extra),
  });
  const check = async (...next: (Floor | Error)[]) => {
    answers.push(...next);
    await watch.check();
  };
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  return { file, watch, check, reads, notices, fail, saved, lines: () => lines };
}

test("progress and a long attempt give no notice, and nothing is inferred from age", async () => {
  const console = terminal();
  const running = order("running", null);
  await console.check(floor({ orders: [running] }, { cursor: 5 }));
  await console.check(floor({ orders: [running] }, { cursor: 7, events: [event(6), event(7, "attempt.ended")] }));
  await console.check(floor({ orders: [running] }, { cursor: 7 }));
  assert.deepEqual(console.notices, []);
  assert.deepEqual(console.lines(), ["since opening: 1 attempts started · 1 ended"]);
});

test("a question, a hold and a block each give one notice, and again only when they change", async () => {
  const console = terminal();
  const open = floor({ requests: [asked("r1")], orders: [order("held", "owner"), order("blocked", "unknown")] });
  await console.check(open);
  await console.check(open);
  assert.equal(console.notices.length, 3, console.notices.join("\n"));
  await console.check(floor({ requests: [asked("r2")] }));
  assert.equal(console.notices.length, 4);
});

test("a curator's run gives no notice while it runs, and one when it was killed", async () => {
  const console = terminal();
  const { revision: _, ...request } = asked("r1");
  const running = { ...request, state: "running" as const, revision: null };
  await console.check(floor({ requests: [running] }));
  assert.deepEqual(console.notices, []);
  const killed = floor({ requests: [{ ...running, runnerGone: true }] });
  await console.check(killed);
  await console.check(killed);
  assert.deepEqual(console.notices, ["run ended: Which answer? [request-]"]);
});

test("acknowledging hides the notice of one terminal only, until the condition changes", async () => {
  const folder = mkdtempSync(join(root, "two-"));
  const one = terminal(join(folder, "s-1.json"));
  const two = terminal(join(folder, "s-2.json"));
  const open = floor({ requests: [asked("r1")] });
  await one.check(open);
  await two.check(open);
  one.watch.acknowledge(open);
  assert.equal(one.watch.unacknowledged(open), 0);
  assert.deepEqual(one.lines(), []);
  assert.equal(two.watch.unacknowledged(open), 1);
  await two.check(open);
  assert.equal(two.lines().length, 1);
  assert.deepEqual(Object.keys(one.saved()).sort(), ["acknowledged", "cursor", "store"]);

  // A reload reads the same file.
  const again = terminal(one.file);
  await again.check(open);
  assert.deepEqual(again.notices, []);
  await again.check(floor());
  assert.deepEqual(again.saved().acknowledged, []);
});

test("a first attach starts at the current cursor and announces no old completion", async () => {
  const console = terminal();
  await console.check(floor({}, { cursor: 9 }));
  assert.deepEqual(console.reads, [undefined]);
  assert.deepEqual(console.notices, []);
  assert.equal(console.saved().cursor, 9);
});

test("an interrupted batch is read again, and a repeated event counts once", async () => {
  const first = terminal();
  await first.check(floor({}, { cursor: 1 }));
  const batch = floor({}, { cursor: 3, events: [event(2, "order.merged", "o1"), event(3)] });
  first.fail.notify = true;
  await assert.rejects(first.check(batch), /interrupted/);
  assert.equal(first.saved().cursor, 1);
  first.fail.notify = false;
  await first.check(batch);
  assert.deepEqual(first.reads, [undefined, 1, 1]);
  assert.deepEqual(first.notices, ["merged: o1"]);
  assert.equal(first.saved().cursor, 3);
  // The same events again, and a sequence with holes, which are other projects' events.
  await first.check(floor({}, { cursor: 8, events: [event(2, "order.merged", "o1"), event(3), event(8)] }));
  assert.deepEqual(first.notices, ["merged: o1"]);
  assert.deepEqual(first.lines(), ["since opening: 2 attempts started · 1 orders merged"]);
});

test("at most five pages are read at once, and the rest follows", async () => {
  const console = terminal();
  await console.check(floor());
  const pages = [1, 2, 3, 4, 5].map((seq) => floor({}, { cursor: seq, events: [event(seq)], more: true }));
  await console.check(...pages);
  assert.deepEqual(console.reads, [undefined, 0, 1, 2, 3, 4]);
  assert.match(console.notices.join("\n"), /there is more/);
  assert.equal(console.saved().cursor, 5);
});

test("a reset, a replaced store and a failed read take the snapshot and say what may be missing", async () => {
  const reset = terminal();
  await reset.check(floor({}, { cursor: 9 }));
  await reset.check(floor({}, { cursor: 2, reset: true }), floor({}, { cursor: 2 }));
  assert.deepEqual(reset.reads, [undefined, 9, undefined]);
  assert.match(reset.notices.join("\n"), /history may be missing/);
  assert.equal(reset.saved().cursor, 2);

  const replaced = terminal();
  await replaced.check(floor({}, { cursor: 4 }));
  await replaced.check(
    floor({}, { store: "b", cursor: 6, events: [event(5, "order.merged")] }),
    floor({ requests: [asked("r1")] }, { store: "b", cursor: 6 }),
  );
  assert.match(replaced.notices[0]!, /history may be missing/);
  assert.equal(replaced.notices.length, 2);
  assert.equal(replaced.saved().store, "b");

  const failed = terminal();
  await failed.check(floor({}, { cursor: 4 }));
  await failed.check(new Error("no floor"));
  assert.deepEqual(failed.lines(), ["no floor"]);
  assert.equal(failed.saved().cursor, 4);
  await failed.check(floor({}, { cursor: 7 }));
  assert.deepEqual(failed.reads, [undefined, 4, undefined]);
  assert.match(failed.notices.join("\n"), /history may be missing/);
});

test("a reload, a session change and a double shutdown leave no timer and no late output", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const folder = mkdtempSync(join(root, "life-"));
  for (const name of ["sessions", "snapshot"]) mkdirSync(join(folder, name));
  const bound: Omit<Binding, "fingerprint"> = {
    repo: root, factory: "t", account: "personal", side: "personal", route: { kind: "none", reason: "test" },
    config: CHURN_CONFIG_DIR!, state: CHURN_STATE_DIR!, churn: "churn", sessions: join(folder, "sessions"),
    snapshot: join(folder, "snapshot"),
  };

  const calls: string[][] = [];
  const signals: AbortSignal[] = [];
  const sent: string[] = [];
  const widgets: (() => { render(width: number): string[] })[] = [];
  const handlers = new Map<string, (event: any, ctx: Context) => any>();
  const stand: Provider = {
    id: "openai-codex", name: "stand", auth: {}, getModels: () => [],
    stream: () => sent.push("stream"),
    streamSimple: () => sent.push("streamSimple"),
  };
  const long = { ...asked("r1"), text: "a question ".repeat(20) };
  const pi: Pi = {
    registerProvider: () => {},
    registerTool: () => {},
    registerCommand: () => {},
    on: (name, handler) => void handlers.set(name, handler),
    async exec(_command, args, { signal }) {
      calls.push(args);
      signals.push(signal!);
      return { code: 0, killed: false, stderr: "", stdout: JSON.stringify(floor({ repo: root, requests: [long] })) };
    },
  };
  process.env.CHURN_CONSOLE = JSON.stringify({ ...bound, fingerprint: fingerprint(bound) });
  try {
    attach(pi, [stand], [], {
      truncateToWidth: (text, width) => text.slice(0, width),
      wrapTextWithAnsi: (text, width) => text.match(new RegExp(`.{1,${width}}`, "g")) ?? [""],
    });
  } finally {
    delete process.env.CHURN_CONSOLE;
  }

  const touched = () => assert.fail("the monitor used something that is the owner's");
  const context = (id: string): Context => ({
    mode: "tui",
    sessionManager: { getSessionId: () => id, getBranch: () => [] },
    ui: {
      notify: () => {},
      setWidget: (_key, content) => {
        assert.ok(!Array.isArray(content));
        widgets.push(content);
      },
      select: touched, confirm: touched, input: touched, editor: touched, custom: touched,
    },
  });
  const start = (id: string) => handlers.get("session_start")!({}, context(id));
  const shutdown = () => handlers.get("session_shutdown")!({}, context("x"));

  await start("one");
  // A narrow terminal, and then a wider one.
  for (const width of [40, 100]) {
    const lines = widgets.at(-1)!().render(width);
    assert.ok(lines.length && lines.every((line) => line.length <= width), lines.join("\n"));
  }
  await start("two");
  assert.ok(signals[0]!.aborted);
  const before = calls.length;
  t.mock.timers.tick(15_000);
  await until(() => calls.length > before, "the new monitor to read");
  assert.equal(calls.length, before + 1);
  shutdown();
  shutdown();
  const after = calls.length;
  const drawn = widgets.length;
  t.mock.timers.tick(60_000);
  await new Promise((done) => setImmediate(done));
  assert.equal(calls.length, after);
  assert.equal(widgets.length, drawn);

  assert.equal(readdirSync(join(folder, "monitor")).filter((name) => name.endsWith(".json")).length, 2);
  assert.ok(calls.every((args) => args[0] === "driver-floor"));
  assert.deepEqual(sent, []);
});
