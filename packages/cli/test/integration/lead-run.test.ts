// One run of the lead (ADR 0037), on the launcher and on the extension itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Role } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import {
  blockOrder, claimAttempt, createOrder, feedbackNotesOf, openDb, queueDigest, setLeadWaits, waitsFor,
} from "../../src/db.ts";
import { runLead } from "../../src/lead-pi.ts";
import lead, { type LeadContext, type LeadWait } from "../../src/lead.ts";
import { fakeModel, withoutPi } from "../fake.ts";

const temp = mkdtempSync(join(tmpdir(), "churn-lead-"));
after(() => rmSync(temp, { recursive: true }));
const home = join(temp, "home");
const state = join(temp, "state");
const paths = statePaths({ CHURN_STATE_DIR: state });
Object.assign(process.env, {
  HOME: home, CHURN_STATE_DIR: state, CHURN_CONFIG_DIR: join(temp, "config"), HC_SESSION: "churn-test-lead",
});

const model = await fakeModel(state, home);
const db = openDb(join(state, "churn.sqlite"));
after(() => db.close());

const role: Role = {
  name: "lead", kind: "lead", instructions: "Order the queue.",
  harness: { type: "pi", model: "fake/fake" },
  guidance: [{ path: "LEAD.md", text: "Prefer running." }],
  secrets: [], permissions: { access: "read", unlisted: "deny", allow: [], deny: [] },
  limits: {} as Role["limits"], mcpServers: {}, skills: [], setupCommands: [], hooks: [],
};

const make = (repo: string, slug: string, extra: Partial<Parameters<typeof createOrder>[1]> = {}) =>
  createOrder(db, { factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h", ...extra })
    .orderId;

/** Gives the order an attempt, so that it has started. */
function start(repo: string, slug: string) {
  const claimed = claimAttempt(db, {
    factory: "t", repo, slug, title: slug, goal: "g", definitionHash: "h", role: "implementer", checks: [],
    minutes: 1, lastRunDir: 0, runDir: (id) => join(temp, id),
  });
  assert.ok("attemptId" in claimed);
}

const release = (orderId: string) => db.prepare("UPDATE orders SET owner_released = 1 WHERE order_id = ?").run(orderId);
const waitsOf = (orderId: string) => waitsFor(db, orderId).map((wait) => [wait.order, wait.reason]);
const entry = (order: string, waitsFor: string[] = [], reason = "why"): LeadWait => ({ order, waitsFor, reason });

/** Lets the model call set_waits with these entries. */
const answer = (orders: LeadWait[]) => (model.scripts[""] = () => [["set_waits", { orders }]]);

test("the lead's waits are stored, from one request", { skip: withoutPi, timeout: 120_000 }, async () => {
  const repo = "/stored";
  const first = make(repo, "s-first", { need: `${"x".repeat(300)}${"y".repeat(50)}` });
  const second = make(repo, "s-second", { need: "Short." });
  const blocked = make(repo, "s-blocked");
  blockOrder(db, blocked, "stuck");
  const orders = [entry(first), entry(second, [first], "Both change one file."), entry(blocked)];
  answer(orders);

  const before = model.bodies.length;
  assert.deepEqual(await runLead(db, role, { paths, repo }), orders);
  assert.deepEqual(waitsOf(second), [[first, "Both change one file."]]);

  const requests = model.bodies.slice(before);
  assert.equal(requests.length, 1);
  const body = requests[0]!;
  const offered = JSON.parse(body).tools.map((tool: { function: { name: string } }) => tool.function.name);
  assert.deepEqual(offered, ["set_waits", "feedback"]);
  for (const part of ["Order the queue.", "# LEAD.md", "Prefer running.", blocked, `${"x".repeat(300)}…`]) {
    assert.ok(body.includes(part), part);
  }
  assert.ok(!body.includes("xy"));
});

test("a cycle is refused and changes nothing", { skip: withoutPi, timeout: 120_000 }, async () => {
  const repo = "/cycle";
  const a = make(repo, "c-a");
  const b = make(repo, "c-b");
  setLeadWaits(db, repo, [entry(b, [a], "kept")]);
  answer([entry(a, [b]), entry(b, [a])]);

  const before = model.bodies.length;
  await assert.rejects(runLead(db, role, { paths, repo }), /ended without setting the waits/);
  const requests = model.bodies.slice(before);
  assert.equal(requests.length, 2);
  assert.match(requests[1]!, /make a cycle/);
  assert.deepEqual([waitsOf(a), waitsOf(b)], [[], [[a, "kept"]]]);
});

test("a model error rejects", { skip: withoutPi, timeout: 120_000 }, async () => {
  const repo = "/error";
  make(repo, "e-a");
  make(repo, "e-b");
  model.scripts[""] = () => "fail";
  await assert.rejects(runLead(db, role, { paths, repo }), /fake model error/);
});

test("no model is called when there is nothing to order", async () => {
  make("/single", "n-single");

  make("/started", "n-one");
  make("/started", "n-two");
  start("/started", "n-one");
  start("/started", "n-two");

  make("/released", "n-running");
  release(make("/released", "n-released"));
  start("/released", "n-running");

  make("/blocked", "n-started");
  blockOrder(db, make("/blocked", "n-blocked"), "stuck");
  start("/blocked", "n-started");

  for (const repo of ["/single", "/started", "/released", "/blocked"]) {
    assert.equal(await runLead(db, role, { paths, repo }, { command: join(temp, "missing") }), undefined, repo);
  }
});

test("an abnormal stop rejects", async () => {
  const repo = "/length";
  make(repo, "l-a");
  make(repo, "l-b");
  const command = join(temp, "pi.mjs");
  const message = { role: "assistant", content: [], stopReason: "length" };
  writeFileSync(
    command,
    `#!/usr/bin/env node\nconsole.log(${JSON.stringify(JSON.stringify({ type: "message_end", message }))});\n`,
    { mode: 0o700 },
  );
  await assert.rejects(runLead(db, role, { paths, repo }, { command }), /the model stopped with reason length/);
});

test("a role whose harness is not pi rejects", async () => {
  const other = { ...role, harness: { type: "claude", model: "m" } };
  await assert.rejects(runLead(db, other, { paths, repo: "/other" }), /harness must be pi, not claude/);
});

/** The extension's tools, on a context for these orders. */
function tool(repo: string, orders: string[], runPid = process.pid) {
  const result = join(temp, `${repo.slice(1)}.result.json`);
  const context: LeadContext = { state, repo, runPid, run: `run-of-${repo.slice(1)}`, orders, result };
  process.env.CHURN_LEAD = JSON.stringify(context);
  const tools = new Map<string, (params: object) => Promise<unknown>>();
  lead({ registerTool: ({ name, execute }) => tools.set(name, (params) => execute("c", params)) });
  delete process.env.CHURN_LEAD;
  return {
    setWaits: (orders: LeadWait[]) => tools.get("set_waits")!({ orders }),
    feedback: (text: string) => tools.get("feedback")!({ text }),
    result,
  };
}

const notesOf = (repo: string) => feedbackNotesOf(db, repo).map(({ role, runId, note }) => [role, runId, note]);

test("set_waits wants an entry for every unstarted order that is not released", async () => {
  const repo = "/missing";
  const a = make(repo, "m-a");
  const b = make(repo, "m-b");
  const freed = make(repo, "m-freed");
  const { setWaits } = tool(repo, [a, b, freed]);
  release(freed);

  await assert.rejects(setWaits([entry(a)]), (error: Error) => error.message.endsWith(`no entry for ${b}`));
  await setWaits([entry(a), entry(b, [a])]);
  assert.deepEqual(waitsOf(b), [[a, "why"]]);
});

test("set_waits cannot make a started order wait", async () => {
  const repo = "/running";
  const a = make(repo, "u-a");
  const b = make(repo, "u-b");
  start(repo, "u-a");

  await assert.rejects(tool(repo, [b]).setWaits([entry(a, [b]), entry(b)]), /has started/);
  assert.deepEqual(waitsOf(a), []);
});

test("set_waits writes nothing once the run has ended", async () => {
  const repo = "/dead";
  const a = make(repo, "x-a");
  const b = make(repo, "x-b");
  const { pid } = spawnSync(process.execPath, ["-e", ""]);

  await assert.rejects(tool(repo, [a, b], pid).setWaits([entry(a), entry(b, [a])]), /has ended/);
  assert.deepEqual(waitsOf(b), []);
});

test("the second feedback call of a run is kept, and reaches no output", async () => {
  const repo = "/noted";
  const a = make(repo, "f-a");
  const b = make(repo, "f-b");
  const { setWaits, feedback, result } = tool(repo, [a, b]);

  await feedback("WISH: first words");
  await feedback("BLOCKED_BY: second words");
  await setWaits([entry(a), entry(b, [a])]);

  assert.deepEqual(notesOf(repo), [["lead", "run-of-noted", "BLOCKED_BY: second words"]]);
  const outputs = [readFileSync(result, "utf8"), JSON.stringify(waitsFor(db, b)), JSON.stringify(queueDigest(db, repo))];
  for (const output of outputs) assert.doesNotMatch(output, /first words|second words/);
});

test("feedback writes nothing once the run has ended", async () => {
  const repo = "/dead-noted";
  const { pid } = spawnSync(process.execPath, ["-e", ""]);

  await assert.rejects(tool(repo, [], pid).feedback("WISH: x"), /has ended/);
  assert.deepEqual(notesOf(repo), []);
});

test("feedback without a recognized value keeps the earlier note", async () => {
  const repo = "/unlabelled";
  const { feedback } = tool(repo, []);

  await feedback("WISH: kept");
  await assert.rejects(feedback("no label here"), /no feedback was recorded/);
  assert.deepEqual(notesOf(repo), [["lead", "run-of-unlabelled", "WISH: kept"]]);
});

test("a run with only feedback sets no waits and rejects", async () => {
  const repo = "/only-feedback";
  make(repo, "o-a");
  make(repo, "o-b");
  const command = join(temp, "pi-feedback.mjs");
  const message = { role: "assistant", content: [], stopReason: "stop" };
  writeFileSync(
    command,
    `#!/usr/bin/env node
const { default: lead } = await import(${JSON.stringify(new URL("../../src/lead.ts", import.meta.url).href)});
const tools = {};
lead({ registerTool: (tool) => (tools[tool.name] = tool) });
await tools.feedback.execute("c", { text: "WISH: only this" });
console.log(${JSON.stringify(JSON.stringify({ type: "message_end", message }))});
`,
    { mode: 0o700 },
  );

  await assert.rejects(runLead(db, role, { paths, repo }, { command }), /ended without setting the waits/);
  assert.deepEqual(feedbackNotesOf(db, repo).map(({ role, note }) => [role, note]), [["lead", "WISH: only this"]]);
});
