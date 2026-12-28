// Against the real hc. Every terminal here carries churn.test=<id> and is acted on by address.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { HcError, type HcDriver, type HcEvent, type HcTerminal } from "@churn/contracts";
import { createHcDriver } from "../../src/index.ts";

const id = randomBytes(4).toString("hex");
const labels = { "churn.test": id };
const hc = createHcDriver();
let started = 0;

after(async () => {
  for (const terminal of await hc.list(labels, { all: true })) {
    await hc.kill(terminal.address);
    await hc.rm(terminal.address);
  }
  await hc.close();
});

const run = (line: string, env: Record<string, string> = {}) =>
  hc.run({ name: `sft-${id}-${++started}`, cwd: import.meta.dirname, labels, command: { line }, env });

const kind = (expected: string) => (error: unknown) => error instanceof HcError && error.kind === expected;

const report = (body: string) => `printf '\\033]7501;${body}\\033\\\\'`;

async function until(address: string, done: (terminal: HcTerminal) => boolean): Promise<HcTerminal> {
  for (let tries = 0; tries < 200; tries++) {
    const terminal = await hc.get(address);
    if (terminal && done(terminal)) return terminal;
    await sleep(50);
  }
  throw new Error(`${address} did not get there`);
}

const finished = (address: string) => until(address, (terminal) => terminal.state === "finished");

async function next(events: AsyncIterator<HcEvent>, wanted: (event: HcEvent) => boolean) {
  for (;;) {
    const { value, done } = await events.next();
    assert.ok(!done, "the events ended");
    if (wanted(value)) return value;
  }
}

function subscribe(driver: HcDriver = hc) {
  const abort = new AbortController();
  return { events: driver.events(labels, abort.signal)[Symbol.asyncIterator](), abort };
}

test("run, read, and exit code", async () => {
  const { address } = await run("echo started; exit 3");
  assert.equal((await finished(address)).exit_code, 3);
  assert.match(await hc.read(address, 10), /started/);
});

test("label sets some labels and keeps the others", async () => {
  const { address } = await run("sleep 60");
  await hc.label(address, { "churn.result": "reported" });
  assert.deepEqual((await hc.get(address))!.labels, { ...labels, "churn.result": "reported" });
});

test("a live name is name_taken", async () => {
  const first = await run("sleep 60");
  await assert.rejects(
    hc.run({ name: first.name!, cwd: "/", labels, command: { argv: ["true"] }, env: {} }),
    kind("name_taken"),
  );
});

test("a finished terminal is found by label", async () => {
  const { address } = await run("true");
  await finished(address);
  const addresses = async (all: boolean) => (await hc.list(labels, { all })).map((terminal) => terminal.address);
  assert.ok((await addresses(true)).includes(address));
  assert.ok(!(await addresses(false)).includes(address));
});

test("env reaches the program", async () => {
  const { address } = await run('echo "got:$CHURN_VALUE"', { CHURN_VALUE: id });
  await finished(address);
  assert.ok((await hc.read(address, 10)).includes(`got:${id}`));
});

test("a terminal outlives the Node process that started it", async () => {
  const address = execFileSync(
    process.execPath,
    ["--import", "tsx", join(import.meta.dirname, "../starter.ts"), id],
    { encoding: "utf8" },
  ).trim();
  await sleep(500);
  assert.equal((await hc.get(address))?.state, "live");
});

test("killing the event child loses no final state", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "churn-hc-"));
  const pids = join(dir, "pids");
  const driver = createHcDriver({ command: ["sh", "-c", 'echo $$ >> "$0"; exec hc connect', pids] });
  t.after(async () => {
    await driver.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { address } = await run("read x; exit 7");
  const { events } = subscribe(driver);
  await next(events, (event) => event.type === "snapshot");
  const child = Number(readFileSync(pids, "utf8").trim());

  // Stopped, then killed: the exit happens while nothing can deliver it.
  process.kill(child, "SIGSTOP");
  await hc.keys(address, ["g", "enter"]);
  await finished(address);
  process.kill(child, "SIGKILL");

  // The next thing that names the terminal must be a new snapshot.
  const event = await next(events, (e) => e.type === "snapshot");
  assert.ok(event.type === "snapshot");
  const terminal = event.terminals.find((candidate) => candidate.address === address);
  assert.deepEqual([terminal?.state, terminal?.exit_code], ["finished", 7]);
});

test("a finished terminal appears in the first snapshot", async () => {
  const { address } = await run("exit 5");
  await finished(address);
  const { events, abort } = subscribe();
  const value: HcEvent = (await events.next()).value;
  abort.abort();
  assert.ok(value.type === "snapshot");
  assert.equal(value.terminals.find((terminal) => terminal.address === address)?.exit_code, 5);
});

test("merged events agree with get, and a blocked program is not typed into", async () => {
  const { events, abort } = subscribe();
  await next(events, (event) => event.type === "snapshot");
  const { address } = await run(
    [
      "read x",
      report("state=working"),
      report("state=blocked:kind=permission:msg=aGVsbG8="),
      "read x",
      "exit 4",
    ].join("; "),
  );
  await hc.keys(address, ["g", "enter"]);

  const changed = (change: string) =>
    next(events, (e) => e.type === "changed" && e.change === change && e.terminal.address === address);
  const turn = await changed("turn");
  assert.ok(turn.type === "changed");
  assert.equal(turn.terminal.state, "live");
  assert.deepEqual(turn.terminal.status, { state: "blocked", kind: "permission", msg: "hello" });
  assert.equal(turn.terminal.turn, (await hc.get(address))!.turn);
  await assert.rejects(hc.sendWhileWorking(address, "no"), kind("blocked"));

  await hc.keys(address, ["enter"]);
  const end = await changed("finished");
  assert.ok(end.type === "changed");
  const now = (await hc.get(address))!;
  for (const key of ["state", "status", "turn", "exit_code", "signal", "reason", "finished_ms"] as const) {
    assert.deepEqual(end.terminal[key], now[key], key);
  }

  await hc.rm(address);
  await next(events, (event) => event.type === "removed" && event.address === address);
  assert.equal(await hc.get(address), undefined);
  abort.abort();
});

test("sendWhileWorking to a program without that status types nothing", async () => {
  const { address } = await run('read x; echo "got:[$x]"');
  await assert.rejects(hc.sendWhileWorking(address, "stray"), kind("status_mismatch"));
  await hc.keys(address, ["enter"]);
  await finished(address);
  assert.match(await hc.read(address, 10), /got:\[\]/);
  await assert.rejects(hc.sendWhileWorking(address, "late"), kind("finished"));
});

test("sendWhileWorking types into a working program", async () => {
  const { address } = await run(`${report("state=working")}; read x; echo "got:[$x]"`);
  await until(address, (terminal) => terminal.status?.state === "working");
  await hc.sendWhileWorking(address, "steer");
  await finished(address);
  assert.match(await hc.read(address, 10), /got:\[steer\]/);
});

test("kill waits for a program that ignores hangup and terminate, and may be repeated", async () => {
  const { address } = await run("trap '' HUP TERM; echo ready; sleep 60");
  while (!(await hc.read(address, 0)).includes("ready")) await sleep(50);
  await hc.kill(address);
  assert.equal((await hc.get(address))?.state, "finished");
  await hc.kill(address);
});

test("interrupt reports what was observed", async () => {
  const { address } = await run("sleep 60");
  assert.equal(typeof (await hc.interrupt(address)).outcome, "string");
});
