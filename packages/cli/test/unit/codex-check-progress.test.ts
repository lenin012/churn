import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "../../src/codex-worker-actions.ts";
import { RESPONSE_MS, TAIL_BYTES } from "../../src/codex-check-progress.ts";
import { boundedCheckOutput, forwardCheckOutput } from "../../src/check.ts";

function setup(commandCheckInMinutes?: number, onLaunch?: (timers: number) => void) {
  let time = 0;
  let tree = "old";
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 0;
  const children: (EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void })[] = [];
  const answers = new Map<number, any>();
  const server = serve({
    read: (name) => name === "codex-rules.json" ? { actions: { check: "any" } } : { worktree: "/tmp", commandCheckInMinutes },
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
  const advance = (ms: number) => { time += ms; for (const [id, timer] of timers) if (timer.at <= time) { timers.delete(id); timer.fn(); } };
  const text = (id: number) => answers.get(id)?.content[0].text as string | undefined;
  const finish = (index = 0, checked = "old") => { children[index]!.emit("message", { type: "checked-tree", tree: checked }); children[index]!.emit("close", 0); };
  return { call, advance, text, finish, children, answers, server, timerCount: () => timers.size };
}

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

test("runner bytes are forwarded separately from verdict diagnostics", async () => {
  const original = process.stdout.write;
  const diagnostics: string[] = [];
  const output: string[] = [];
  process.stdout.write = ((chunk: string | Buffer) => { diagnostics.push(chunk.toString()); return true; }) as typeof process.stdout.write;
  try {
    await forwardCheckOutput(async () => {
      process.stdout.write(Buffer.from("runner output"));
      process.stdout.write("ordinary diagnostic");
    }, (chunk) => output.push(chunk.toString()));
    assert.deepEqual(output, ["runner output"]);
    assert.deepEqual(diagnostics, ["ordinary diagnostic"]);
  } finally {
    process.stdout.write = original;
  }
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

test("a failed check's mutation diagnostic reaches the Codex verdict", async () => {
  const s = setup();
  s.call(1);
  const dir = mkdtempSync(join(tmpdir(), "churn-mutation-"));
  const diagnostic = "tracked file mutation";
  const log = join(dir, "check.log");
  writeFileSync(log, "");
  writeFileSync(join(dir, "attempt.json"), JSON.stringify({
    id: "test", repo: dir, worktree: dir, harness: "codex", checks: [{ name: "typecheck" }],
  }));
  const modules: Record<string, string> = {
    "./admission.ts": "export async function assertAttemptAdmitted() {}",
    "./state.ts": "export function pathsOfRun() { return { db: 'test' }; }",
    "./db.ts": "export function openDb() { return { close() {} }; } export function lock() { return () => {}; } export function featureOf() {} export function isStopped() {} export function orderOfAttempt() {} export function unfinishedAttempts() {}",
    "./checks.ts": `export function filesTree() { return 'old'; } export function readSelections() { return new Map(); }
      export async function passOrRun() { return [{ passed: false, ran: true, logPath: ${JSON.stringify(log)}, mutationReason: ${JSON.stringify(diagnostic)} }]; }
      export function assertNamed() {} export function changedNamed() {} export function pickFiles() {} export function saveSelection() {}`,
  };
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes("/src/check.ts?") && modules[specifier]) {
      return { url: `data:text/javascript,${encodeURIComponent(modules[specifier])}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  } });
  const originalLog = console.log;
  const originalConnected = Object.getOwnPropertyDescriptor(process, "connected");
  const originalSend = process.send;
  const originalExit = process.exitCode;
  const originalAttempt = process.env.CHURN_ATTEMPT;
  const originalEnv = process.env.CHURN_CHECK_ENV;
  try {
    process.env.CHURN_ATTEMPT = dir;
    process.env.CHURN_CHECK_ENV = "{}";
    Object.defineProperty(process, "connected", { configurable: true, value: true });
    process.send = ((message: unknown, callback: () => void) => { s.children[0]!.emit("message", message); callback(); return true; }) as typeof process.send;
    console.log = (message) => { s.children[0]!.stdout.emit("data", Buffer.from(`${message}\n`)); };
    const moduleUrl = new URL("../../src/check.ts?mutation-test", import.meta.url).href;
    const { check } = await import(moduleUrl) as typeof import("../../src/check.ts");
    await check();
    assert.equal(process.exitCode, 1);
    s.children[0]!.emit("close", 1);
  } finally {
    hook.deregister();
    console.log = originalLog;
    if (originalConnected) Object.defineProperty(process, "connected", originalConnected);
    else delete (process as { connected?: boolean }).connected;
    process.send = originalSend;
    process.exitCode = originalExit;
    if (originalAttempt === undefined) delete process.env.CHURN_ATTEMPT; else process.env.CHURN_ATTEMPT = originalAttempt;
    if (originalEnv === undefined) delete process.env.CHURN_CHECK_ENV; else process.env.CHURN_CHECK_ENV = originalEnv;
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(s.text(1)!.includes(diagnostic));
  assert.equal(s.answers.get(1).isError, true);
});

test("a fast verdict clears its deadline", () => {
  const fast = setup();
  fast.call(1); fast.finish(); fast.advance(RESPONSE_MS);
  assert.match(fast.text(1)!, /Verdict is current/);
  assert.equal(fast.timerCount(), 0);
});
