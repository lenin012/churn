import { churn, cli, configure, makeRepo, repo, root, TEST_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { statePaths } from "@churn/journal";
import { createOrder, createRequest, type Db, feedbackNotesOf, openDb, openDbForReading, orderRevision, ownerHold } from "../../src/db.ts";
import { launchMark } from "../../src/driver-feedback.ts";
import { pages } from "../../src/driver-guide-pages.ts";
import { foremanFactory } from "../foreman-factory.ts";

makeRepo(foremanFactory());
configure(`side: personal\nfactories:\n  - path: ${repo}\ntrees:\n  - path: ${root}\n    accounts: [personal]\n`);
// No provider key of the caller comes along to the server or to the commands.
for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|OPENAI|CODEX|GEMINI)_/.test(name)) delete process.env[name];

const path = statePaths(process.env, "t").db;

function read<T>(query: (db: Db) => T): T {
  const db = openDbForReading(path);
  try {
    return query(db);
  } finally {
    db.close();
  }
}

/** A `churn driver-mcp` server over stdio, killed with its process group at the end of the test. */
function serve(t: TestContext, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [cli, "driver-mcp", "--repo", repo],
    { cwd: repo, env: { ...process.env, ...env }, detached: true, stdio: "pipe" });
  t.after(() => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { stderr += text; });

  const waiting = new Map<string | number, (response: any) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const response = JSON.parse(line);
    waiting.get(response.id)?.(response);
  });
  const request = (requestId: string | number, method: string, params?: object) => new Promise<any>((resolve, reject) => {
    const limit = setTimeout(() => reject(new Error(`no response to ${method}: ${stderr}`)), 30_000);
    waiting.set(requestId, (response) => {
      clearTimeout(limit);
      waiting.delete(requestId);
      resolve(response);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`);
  });
  let calls = 10;
  const send = (method: string, params?: object) => request(calls++, method, params);
  const call = async (name: string, args: object) => (await send("tools/call", { name, arguments: args })).result;
  /** Ends the input, and expects the server and its process group to end with it. */
  const close = async () => {
    const closed = once(child, "close", { signal: AbortSignal.timeout(30_000) });
    child.stdin.end();
    assert.deepEqual(await closed, [0, null], stderr);
    assert.throws(() => process.kill(-child.pid!, 0), { code: "ESRCH" });
  };
  return { request, send, call, close };
}

// Before the relay test, which issues a grant.
test("guide matches the CLI and refuses a repository override", { timeout: TEST_LIMIT_MS }, async (t) => {
  const { send, call, close } = serve(t);
  const listed = await send("tools/list");
  assert.ok(listed.result.tools.some((tool: { name: string }) => tool.name === "guide"));

  const printed = (topic?: string) => {
    const result = churn(topic === undefined ? ["guide"] : ["guide", topic]);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.replace(/\n$/, "");
  };
  for (const topic of [undefined, ...Object.keys(pages), "project"]) {
    const result = await call("guide", topic === undefined ? {} : { topic });
    assert.equal(result.isError, undefined, result.content[0].text);
    assert.equal(result.content[0].text, printed(topic), topic);
  }

  const file = join(repo, ".factory/factory.yaml");
  const definition = readFileSync(file, "utf8");
  t.after(() => writeFileSync(file, definition));
  assert.ok(!(await call("guide", { topic: "project" })).content[0].text.includes("later/**"));
  writeFileSync(file, definition.replace("  limits:\n", "  protectedPaths: [\"later/**\"]\n  limits:\n"));
  assert.match((await call("guide", { topic: "project" })).content[0].text, /^- later\/\*\*$/m);

  const override = await send("tools/call", { name: "guide", arguments: { topic: "project", repo: root } });
  assert.equal(override.error.code, -32602);
  const unknown = await call("guide", { topic: "nothing-here" });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /^unknown topic; the topics are workflow, .*project$/);
  await close();
});

const launched = { CHURN_LAUNCH: launchMark("churn-launch-test", repo) };
const notes = () => {
  const db = openDb(path);
  try { return feedbackNotesOf(db, repo); } finally { db.close(); }
};
const noteFile = (text: string) => {
  const file = join(root, "note.md");
  writeFileSync(file, text);
  return file;
};
function seed(slug: string, of = repo) {
  const db = openDb(path);
  try {
    return {
      order: createOrder(db, { factory: "t", repo: of, slug, title: slug, goal: "goal", direct: true, definitionHash: "hash" }).orderId,
      request: createRequest(db, { repo: of, text: slug }),
    };
  } finally { db.close(); }
}

test("feedback without this project's launch identity is refused", { timeout: TEST_LIMIT_MS }, async (t) => {
  const file = noteFile("WISH: a note\n");
  const marks = [undefined, "nonsense", "null", JSON.stringify({ repo }), launchMark("churn-launch-other", root)];
  for (const mark of marks) {
    const env: Record<string, string> = mark === undefined ? {} : { CHURN_LAUNCH: mark };
    const { call, close } = serve(t, env);
    const result = await call("feedback", { text: "WISH: a note" });
    assert.equal(result.isError, true, mark);
    assert.match(result.content[0].text, /no launch identity for this project/);
    await close();
    const command = churn(["feedback", "--text-file", file], env);
    assert.equal(command.status, 1, command.stdout);
    assert.match(command.stderr, /no launch identity for this project/);
  }
  assert.deepEqual(notes(), []);
});

test("feedback refuses two targets, and unknown or foreign ones, without writing", { timeout: TEST_LIMIT_MS }, async (t) => {
  const own = seed("targets");
  const foreign = seed("foreign", root);
  const { call, close } = serve(t, launched);
  for (const [target, diagnostic] of [
    [{ order: own.order, request: own.request }, /not both/],
    [{ order: "t/unknown" }, /no work order/],
    [{ request: "unknown" }, /no request/],
    [{ order: foreign.order }, /outside the bound project/],
    [{ request: foreign.request }, /outside the bound project/],
  ] as const) {
    const result = await call("feedback", { text: "WISH: a note", ...target });
    assert.equal(result.isError, true, JSON.stringify(target));
    assert.match(result.content[0].text, diagnostic);
  }
  await close();
  assert.deepEqual(notes(), []);
});

test("feedback without a recognized value is an error and writes nothing", { timeout: TEST_LIMIT_MS }, async (t) => {
  const { call, close } = serve(t, launched);
  for (const text of ["it was slow", "WISH:", "OTHER: x"]) {
    const result = await call("feedback", { text });
    assert.equal(result.isError, true, text);
    assert.match(result.content[0].text, /no feedback was recorded/);
  }
  await close();
  const command = churn(["feedback", "--text-file", noteFile("it was slow\n")], launched);
  assert.equal(command.status, 1, command.stdout);
  assert.match(command.stderr, /no feedback was recorded/);
  assert.deepEqual(notes(), []);
});

test("churn feedback takes a text file and at most one target", { timeout: TEST_LIMIT_MS }, () => {
  const own = seed("options");
  const file = noteFile("WISH: a note\n");
  for (const args of [
    [], ["--order", own.order], ["extra", "--text-file", file], ["--text-file", file, "--repo", repo],
    ["--text-file", file, "--order", ""], ["--text-file", file, "--request", " "],
  ]) {
    const result = churn(["feedback", ...args], launched);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /^usage:/, args.join(" "));
  }
  const both = churn(["feedback", "--text-file", file, "--order", own.order, "--request", own.request], launched);
  assert.equal(both.status, 1, both.stdout);
  assert.match(both.stderr, /not both/);
  assert.deepEqual(notes(), []);
});

// Before the relay test, which issues a grant.
test("feedback needs no grant", { timeout: TEST_LIMIT_MS }, async (t) => {
  const own = seed("noted");
  const revision = read((db) => orderRevision(db, own.order));
  const work = () => read((db) => ["orders", "tasks", "requests", "events"].map((table) =>
    db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n));
  const before = work();

  const { call, close } = serve(t, launched);
  const result = await call("feedback", { text: "WISH: from the tool", order: own.order });
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.deepEqual(JSON.parse(result.content[0].text), { recorded: true });
  await close();
  const command = churn(["feedback", "--text-file", noteFile("BLOCKED_BY: from the command\n"), "--request", own.request], launched);
  assert.equal(command.status, 0, command.stderr);
  assert.deepEqual(JSON.parse(command.stdout), { recorded: true });

  assert.deepEqual(notes().map(({ role, runId, orderId, requestId, note }) => [role, runId, orderId, requestId, note]), [
    ["driver", "churn-launch-test", own.order, null, "WISH: from the tool"],
    ["driver", "churn-launch-test", null, own.request, "BLOCKED_BY: from the command"],
  ]);
  assert.equal(read((db) => orderRevision(db, own.order)), revision);
  assert.deepEqual(work(), before);

  const view = (name: string) => {
    const result = churn([name, "--repo", repo, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).feedback;
  };
  assert.deepEqual(view("report"), notes());
  assert.deepEqual(view("recap"), { count: 2, items: notes(), gaps: [] });
});

test("churn driver-mcp serves reads and grant-guarded relays over stdio", { timeout: TEST_LIMIT_MS }, async (t) => {
  const db = openDb(path);
  let id: string;
  try {
    id = createOrder(db, { factory: "t", repo, slug: "held", title: "Held order", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
  } finally {
    db.close();
  }

  const { request, send, call, close } = serve(t);
  const [initialized, listed] = await Promise.all([
    request("first", "initialize", { protocolVersion: "2025-03-26" }),
    request(2, "tools/list"),
  ]);
  assert.equal(initialized.id, "first");
  assert.equal(initialized.result.protocolVersion, "2025-03-26");
  assert.equal(listed.id, 2);
  assert.deepEqual(listed.result.tools.map((tool: { name: string }) => tool.name), ["floor", "order", "request", "diff", "guide", "relay", "feedback"]);

  const annotated = (await send("tools/call", { name: "order", arguments: { id }, _meta: { progressToken: 1 } })).result;
  const { order } = JSON.parse(annotated.content[0].text);
  assert.deepEqual([order.order, order.title], [id, "Held order"]);
  const revision: string = order.orderRevision;
  assert.equal(revision, read((db) => orderRevision(db, id)));

  const hold = { operation: "hold", key: "hold", id, revision };
  const refused = await call("relay", hold);
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /No live driver grant/);
  assert.equal(read((db) => ownerHold(db, id)), undefined);
  assert.equal(read((db) => orderRevision(db, id)), revision);

  const granted = churn(["driver-grant", "issue", "--repo", repo, "--until", "2099-01-01T00:00:00Z"]);
  assert.equal(granted.status, 0, granted.stderr);

  const held = await call("relay", hold);
  assert.equal(held.isError, undefined, held.content[0].text);
  const persisted = read((db) => ownerHold(db, id));
  assert.equal(persisted?.by, "driver");
  const heldRevision = read((db) => orderRevision(db, id));

  const stale = await call("relay", { operation: "release", key: "release", id, revision });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /has changed since it was read/);
  assert.deepEqual(read((db) => ownerHold(db, id)), persisted);
  assert.equal(read((db) => orderRevision(db, id)), heldRevision);
  await close();
});
