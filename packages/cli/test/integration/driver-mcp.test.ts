import { churn, cli, configure, makeRepo, repo, root, TEST_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { statePaths } from "@churn/journal";
import { createOrder, type Db, openDb, openDbForReading, orderRevision, ownerHold } from "../../src/db.ts";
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

test("churn driver-mcp serves reads and grant-guarded relays over stdio", { timeout: TEST_LIMIT_MS }, async (t) => {
  const db = openDb(path);
  let id: string;
  try {
    id = createOrder(db, { factory: "t", repo, slug: "held", title: "Held order", goal: "goal", direct: true, definitionHash: "hash" }).orderId;
  } finally {
    db.close();
  }

  const child = spawn(process.execPath, [cli, "driver-mcp", "--repo", repo], { cwd: repo, detached: true, stdio: "pipe" });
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
  const call = async (name: string, args: object) => (await request(calls++, "tools/call", { name, arguments: args })).result;

  const [initialized, listed] = await Promise.all([
    request("first", "initialize", { protocolVersion: "2025-03-26" }),
    request(2, "tools/list"),
  ]);
  assert.equal(initialized.id, "first");
  assert.equal(initialized.result.protocolVersion, "2025-03-26");
  assert.equal(listed.id, 2);
  assert.deepEqual(listed.result.tools.map((tool: { name: string }) => tool.name), ["floor", "order", "request", "diff", "relay"]);

  const annotated = (await request(calls++, "tools/call", { name: "order", arguments: { id }, _meta: { progressToken: 1 } })).result;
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

  const closed = once(child, "close", { signal: AbortSignal.timeout(30_000) });
  child.stdin.end();
  assert.deepEqual(await closed, [0, null], stderr);
  assert.throws(() => process.kill(-child.pid!, 0), { code: "ESRCH" });
});
