import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "../../src/codex-worker-actions.ts";
import { RESPONSE_MS, TAIL_BYTES } from "../../src/codex-check-progress.ts";
import { boundedCheckOutput, reportCheckFailure } from "../../src/check.ts";
import { passOrRun } from "../../src/checks.ts";
import type { Db } from "../../src/db.ts";
import { spawn } from "node:child_process";

function setup(commandCheckInMinutes?: number, onLaunch?: (timers: number) => void) {
  let time = 0;
  let tree = "old";
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 0;
  const children: (EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void })[] = [];
  const answers = new Map<number, any>();
  const server = serve({
    read: (name) => name === "codex-rules.json" ? { actions: { check: "any", rm: true } } : { worktree: "/tmp", commandCheckInMinutes },
    launch: () => {
      onLaunch?.(timers.size);
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => {} });
      children.push(child);
      return child as unknown as ChildProcess;
    },
    observe: () => tree,
    answer: (message) => answers.set(message.id, message.result),
    now: () => time,
    setTimer: (fn, ms) => { const id = ++next; timers.set(id, { at: time + ms, fn }); return id as unknown as ReturnType<typeof setTimeout>; },
    clearTimer: (timer) => { timers.delete(timer as unknown as number); },
  });
  const call = (id: number, args: object = {}) => server.receive(JSON.stringify({ id, method: "tools/call", params: { name: "churn_check", arguments: args } }));
  const rm = (id: number) => server.receive(JSON.stringify({ id, method: "tools/call", params: { name: "churn_rm", arguments: { path: "file" } } }));
  const advance = (ms: number) => { time += ms; for (const [id, timer] of timers) if (timer.at <= time) { timers.delete(id); timer.fn(); } };
  const text = (id: number) => answers.get(id)?.content[0].text as string | undefined;
  const finish = (index = 0, checked = "old") => { children[index]!.emit("message", { type: "checked-tree", tree: checked }); children[index]!.emit("close", 0); };
  return { call, rm, advance, text, finish, children, answers, server, timerCount: () => timers.size };
}

test("disconnect retains outstanding check and removal responses until close", () => {
  const s = setup();
  s.call(1);
  s.call(2);
  s.rm(3);
  s.server.disconnect();
  assert.equal(s.timerCount(), 0);
  s.children[0]!.stdout.emit("data", Buffer.from("check result"));
  s.finish();
  s.children[1]!.stdout.emit("data", Buffer.from("removed"));
  s.children[1]!.emit("close", 0);
  assert.match(s.text(1)!, /check result/);
  assert.match(s.text(2)!, /check result/);
  assert.equal(s.text(3), "removed");
});

test("removal returns its child result and cancellation suppresses it", () => {
  const s = setup();
  s.rm(1);
  s.children[0]!.stderr.emit("data", Buffer.from("failed to remove"));
  s.children[0]!.emit("close", 1);
  assert.equal(s.text(1), "failed to remove");
  assert.equal(s.answers.get(1).isError, true);
  s.rm(2);
  let signal: string | undefined;
  s.children[1]!.kill = ((value: string) => { signal = value; }) as () => void;
  s.server.receive(JSON.stringify({ method: "notifications/cancelled", params: { requestId: 2 } }));
  assert.equal(signal, "SIGTERM");
  s.children[1]!.emit("close", 0);
  assert.equal(s.text(2), undefined);
});

test("runner streams reach the log and callback while the failure hint uses stdout", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "churn-runner-"));
  const log = join(dir, "unit.log");
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdio: [],
    pid: undefined, exitCode: null, signalCode: null });
  const chunks: string[] = [];
  const diagnostic: string[] = [];
  t.mock.method(process.stdout, "write", ((chunk: string | Uint8Array) => { diagnostic.push(chunk.toString()); return true; }) as typeof process.stdout.write);
  try {
    const db = { prepare: () => ({ get: () => undefined }) } as unknown as Db;
    const result = passOrRun(db, "attempt", { name: "unit", run: "test", timeoutMinutes: 1, required: true }, {
      worktree: dir, runDir: dir, tree: "tree", logDir: dir, env: {},
      onChunk: (chunk) => { chunks.push(chunk.toString()); assert.match(readFileSync(log, "utf8"), new RegExp(chunk.toString())); },
    }, {
      treeOf: () => "tree",
      snapshot: () => [new Map(), new Map()],
      launch: (() => child) as unknown as typeof spawn,
    });
    child.stdout.emit("data", Buffer.from("stdout chunk\n"));
    child.stderr.emit("data", Buffer.from("stderr chunk\n"));
    child.emit("close", 1);
    assert.equal((await result)[0]!.passed, false);
    assert.deepEqual(chunks, ["stdout chunk\n", "stderr chunk\n"]);
    assert.match(readFileSync(log, "utf8"), /stdout chunk\nstderr chunk\nchurn: a check gets only a short environment/);
    assert.match(diagnostic.join(""), /churn: a check gets only a short environment/);
    assert.doesNotMatch(diagnostic.join(""), /stdout chunk|stderr chunk/);
  } finally {
    t.mock.restoreAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the response deadline is independent of the configured interval", () => {
  for (const interval of [undefined, 0.1, 15]) {
    const s = setup(interval);
    s.call(1);
    s.advance(60_000);
    assert.match(s.text(1)!, /preparing or waiting/);
  }
});

test("bounded progress, arbitration, output tail and eventual verdict share one run", () => {
  const s = setup();
  s.call(1);
  const child = s.children[0]!;
  child.emit("message", { type: "check-current", name: "typecheck" });
  s.call(2, { check: "unit" });
  assert.match(s.text(2)!, /typecheck is active.*neither queued nor started/);
  s.advance(RESPONSE_MS);
  assert.match(s.text(1)!, /preparing or waiting.*neither a verdict nor a proof/s);
  child.emit("message", { type: "check-current", name: "unit" });
  child.emit("message", { type: "check-executing" });
  child.emit("message", { type: "check-output", name: "unit", data: Buffer.from("x".repeat(TAIL_BYTES + 100) + "old-end").toString("base64") });
  s.call(3);
  s.advance(RESPONSE_MS);
  assert.match(s.text(3)!, /unit: executing/);
  assert.equal(s.text(3)!.includes("x".repeat(TAIL_BYTES + 1)), false);
  assert.match(s.text(3)!, /old-end/);
  assert.doesNotMatch(s.text(3)!, /files completed/);
  child.emit("message", { type: "check-current", name: "rules" });
  child.emit("message", { type: "check-output", name: "unit", data: Buffer.from("delayed-old-output").toString("base64") });
  child.emit("message", { type: "check-output", name: "rules", data: Buffer.from("...new-end").toString("base64") });
  s.call(4);
  s.advance(RESPONSE_MS);
  assert.match(s.text(4)!, /rules: preparing or waiting/);
  assert.match(s.text(4)!, /\.\.\.new-end/);
  assert.doesNotMatch(s.text(4)!, /xxxx/);
  assert.doesNotMatch(s.text(4)!, /old-end|delayed-old-output/);
  child.stdout.emit("data", Buffer.from("passed"));
  s.finish();
  s.call(5);
  assert.match(s.text(5)!, /passed[\s\S]*Verdict is current/);
  assert.doesNotMatch(s.text(5)!, /xxxx|\.\.\./);
  assert.equal(s.children.length, 1);
});

test("the deadline is armed before launch and cleared if launch fails", () => {
  let armed = 0;
  let first = true;
  const s = setup(undefined, (timers) => { armed = timers; if (first) { first = false; throw new Error("launch failed"); } });
  s.call(1);
  assert.equal(armed, 1);
  assert.match(s.text(1)!, /launch failed/);
  assert.equal(s.timerCount(), 0);
  s.call(2);
  assert.equal(s.children.length, 1);
  s.advance(RESPONSE_MS);
  assert.match(s.text(1)!, /launch failed/);
});

test("matching calls have independent deadlines and share the original elapsed time", () => {
  const s = setup();
  s.call(1, { check: "unit" });
  s.advance(20_000);
  s.call(2, { check: "unit" });
  s.call(3, { check: "rules" });
  assert.match(s.text(3)!, /neither queued nor started/);
  s.advance(35_000);
  assert.match(s.text(1)!, /55 seconds elapsed/);
  assert.equal(s.text(2), undefined);
  s.advance(20_000);
  assert.match(s.text(2)!, /75 seconds elapsed/);
  assert.equal(s.children.length, 1);
  s.finish();
  s.call(4, { check: "unit" });
  assert.match(s.text(4)!, /Verdict is current/);
  assert.equal(s.children.length, 1);
});

test("cancellation holds the active slot until the child closes", () => {
  const s = setup();
  s.call(1);
  s.call(4);
  s.server.receive(JSON.stringify({ method: "notifications/cancelled", params: { requestId: 1 } }));
  assert.equal(s.text(1), undefined);
  assert.match(s.text(4)!, /Check cancelled/);
  assert.equal(s.timerCount(), 0);
  s.call(2);
  assert.match(s.text(2)!, /neither queued nor started.*cancelled child exits/);
  assert.equal(s.children.length, 1);
  s.finish();
  s.call(3);
  assert.equal(s.children.length, 2);
});

test("disconnect kills an active check after its progress response", () => {
  const s = setup();
  s.call(1);
  s.advance(RESPONSE_MS);
  let killed = false;
  s.children[0]!.kill = () => { killed = true; };
  s.server.disconnect();
  assert.equal(killed, true);
});

test("cancelling a completed progress request does not cancel its shared check", () => {
  const s = setup();
  s.call(1); s.advance(RESPONSE_MS); s.call(2);
  let killed = false;
  s.children[0]!.kill = () => { killed = true; };
  s.server.receive(JSON.stringify({ method: "notifications/cancelled", params: { requestId: 1 } }));
  assert.equal(killed, false);
  s.finish();
  assert.match(s.text(2)!, /Verdict is current/);
});

test("producer keeps only a bounded pending output tail under backpressure", () => {
  const sent: string[] = [];
  const callbacks: (() => void)[] = [];
  const output = boundedCheckOutput((chunk, done) => { sent.push(chunk.toString()); callbacks.push(done); });
  output(Buffer.from("first"));
  output(Buffer.from("old".repeat(TAIL_BYTES)));
  output(Buffer.from("newest"));
  assert.deepEqual(sent, ["first"]);
  callbacks.shift()!();
  assert.equal(sent[1]!.length, TAIL_BYTES);
  assert.match(sent[1]!, /newest$/);
});

test("delayed buffered output cannot cross a check boundary", () => {
  const s = setup();
  s.call(1);
  const child = s.children[0]!;
  const callbacks: (() => void)[] = [];
  const unit = boundedCheckOutput((chunk, done) => {
    child.emit("message", { type: "check-output", name: "unit", data: chunk.toString("base64") });
    callbacks.push(done);
  });
  child.emit("message", { type: "check-current", name: "unit" });
  unit(Buffer.from("unit first"));
  unit(Buffer.from("unit delayed"));
  child.emit("message", { type: "check-current", name: "rules" });
  callbacks.shift()!();
  child.emit("message", { type: "check-output", name: "rules", data: Buffer.from("rules output").toString("base64") });
  s.advance(RESPONSE_MS);
  assert.match(s.text(1)!, /rules output/);
  assert.doesNotMatch(s.text(1)!, /unit delayed|unit first/);
});

test("a failed check reports its mutation diagnostic before the log and remaining checks", () => {
  const dir = mkdtempSync(join(tmpdir(), "churn-mutation-"));
  const diagnostic = "tracked file mutation";
  const log = join(dir, "check.log");
  try {
    writeFileSync(log, "check output\n");
    const output: string[] = [];
    const failed = { name: "typecheck", passed: false, ran: true, logPath: log, mutationReason: diagnostic,
      command: "check", exitCode: 0, timedOut: false, outputSha256: "hash", ranAt: "now" };
    assert.equal(reportCheckFailure([failed], ["unit"], true, (text) => output.push(text)), true);
    assert.deepEqual(output, [diagnostic, "check output", "not run: unit"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fast verdict clears its deadline", () => {
  const fast = setup();
  fast.call(1); fast.finish(); fast.advance(RESPONSE_MS);
  assert.match(fast.text(1)!, /Verdict is current/);
  assert.equal(fast.timerCount(), 0);
});
