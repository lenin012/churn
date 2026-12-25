import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Command, CommandResult, Live, RoomEntry, WorkItem } from "@sf/contracts";
import { WebSocket } from "ws";
import { startServer, type Server } from "../../src/server/index.ts";

const TOKEN = "test-token";
const auth = { authorization: `Bearer ${TOKEN}` };

const DAY = 24 * 60 * 60 * 1000;
function item(id: string, rest: Partial<WorkItem> = {}): WorkItem {
  return {
    id,
    factory: "f",
    definition: "d",
    title: "Title",
    body: "",
    status: "running",
    branch: `sf/${id}`,
    base: "abc",
    tries: {},
    runs: [],
    checks: [],
    controlSeq: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...rest,
  };
}

const listeners = new Set<(message: Live) => void>();
const viewListeners = new Set<(message: Live) => void>();
const executed: { id: string; command: Command; by: string }[] = [];
const entry: RoomEntry = { id: 1, at: "2026-12-25T00:00:00Z", from: "owner", text: "hi" };
let items: WorkItem[];
let server: Server;
let root: string;
let base: string;
let onItems = () => {};

before(async () => {
  root = await mkdtemp(join(tmpdir(), "sf-server-"));
  const webDir = join(root, "dist");
  await mkdir(join(webDir, "assets"), { recursive: true });
  await writeFile(join(webDir, "index.html"), "<p>app</p>");
  await writeFile(join(webDir, "assets", "app.js"), "export {};");
  await writeFile(join(root, "secret.txt"), "secret");
  await writeFile(join(root, "test.log"), "tests 1\n");
  const check = { check: "test", commit: "abc", required: true, status: "passed" as const, startedAt: "2026-12-25T00:00:00Z" };
  items = [
    item("sf-1", {
      runs: [{ id: "sf-1/implement/1", stage: "implement", attempt: 1, role: "r", launch: 1, terminal: { name: "n", address: "t7" }, sessionId: "s", startedAt: "2026-12-25T00:00:00Z" }],
      checks: [
        { ...check, id: "sf-1/checks/1/test", logPath: join(root, "test.log") },
        { ...check, id: "sf-1/checks/2/test", logPath: join(root, "gone.log") },
      ],
    }),
    item("sf-2", { status: "done", updatedAt: new Date(Date.now() - 6 * DAY).toISOString() }),
    item("sf-3", { status: "done", updatedAt: new Date(Date.now() - 8 * DAY).toISOString() }),
    item("sf-4", { status: "blocked", updatedAt: new Date(Date.now() - 30 * DAY).toISOString() }),
  ];
  const subscribeTo = (set: typeof listeners) => (listener: (message: Live) => void) => {
    set.add(listener);
    return () => void set.delete(listener);
  };
  server = await startServer({
    engine: {
      async execute(id, command, by): Promise<CommandResult> {
        executed.push({ id, command, by });
        return command.type === "work.create" ? { ok: true, item: "sf-9" } : { ok: false, error: "stale", message: "no" };
      },
      items: async () => {
        onItems();
        return items;
      },
      item: async (id) => items.find((candidate) => candidate.id === id),
      entries: async () => [entry],
      subscribe: subscribeTo(listeners),
    },
    journal: {
      read: async (id, after = 0) => ({ events: [{ v: 1, at: "2026-12-25T00:00:00Z", key: `${id}:created`, type: "item.created", title: "Title" }], next: after + 1 }),
    },
    views: {
      factories: async () => [{ id: "f", name: "F", path: "/f", foreman: false }],
      direction: async () => ({ todos: [], recentTools: [], denied: [] }),
      diff: async () => "diff --git a/x b/x\n",
      subscribe: subscribeTo(viewListeners),
    },
    webDir,
    token: TOKEN,
    port: 0,
  });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
  await rm(root, { recursive: true });
});

/** node:http, because fetch does not let a test set Host. */
function call(path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port: server.port, path, method: options.method ?? "GET", headers: { ...auth, ...options.headers } },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body }));
      },
    );
    request.on("error", reject);
    request.end(options.body);
  });
}

const json = async (path: string) => JSON.parse((await call(path)).body);
const post = (body: string) => call("/api/commands", { method: "POST", body });

test("GET /api/state has open items and those closed in the last 7 days", async () => {
  const state = await json("/api/state");
  assert.deepEqual(state.factories.map((factory: { id: string }) => factory.id), ["f"]);
  assert.deepEqual(state.items.map((found: WorkItem) => found.id), ["sf-1", "sf-2", "sf-4"]);
});

test("GET /api/items/:id has entries, direction, and the attach command", async () => {
  const response = await json("/api/items/sf-1");
  assert.equal(response.item.id, "sf-1");
  assert.deepEqual(response.entries, [entry]);
  assert.deepEqual(response.direction, { todos: [], recentTools: [], denied: [] });
  assert.equal(response.attach, "hc attach t7");
  assert.equal((await json("/api/items/sf-2")).attach, undefined);
  assert.equal((await call("/api/items/sf-99")).status, 404);
});

test("GET /api/items/:id/events passes `after` to the journal", async () => {
  const response = await json("/api/items/sf-1/events?after=41");
  assert.equal(response.next, 42);
  assert.equal(response.events[0].key, "sf-1:created");
  assert.equal((await json("/api/items/sf-1/events")).next, 1);
  assert.equal((await call("/api/items/sf-1/events?after=-1")).status, 400);
});

test("GET /api/items/:id/diff is text", async () => {
  const response = await call("/api/items/sf-1/diff");
  assert.equal(response.headers["content-type"], "text/plain; charset=utf-8");
  assert.equal(response.body, "diff --git a/x b/x\n");
});

test("GET /api/items/:id/checks/:n/:check is the check's log", async () => {
  const response = await call("/api/items/sf-1/checks/1/test");
  assert.equal(response.headers["content-type"], "text/plain; charset=utf-8");
  assert.equal(response.body, "tests 1\n");
  assert.equal((await call("/api/items/sf-1/checks/1/lint")).status, 404);
  assert.equal((await call("/api/items/sf-1/checks/2/test")).status, 404, "log file is missing");
});

test("GET /api/factories/:id/entries", async () => {
  assert.deepEqual(await json("/api/factories/f/entries?limit=5"), { entries: [entry] });
  assert.equal((await call("/api/factories/nope/entries")).status, 404);
  assert.equal((await call("/api/factories/f/entries?limit=x")).status, 400);
});

test("POST /api/commands runs the command as the owner", async () => {
  const command: Command = { type: "work.create", factory: "f", title: "T", body: "" };
  const response = await post(JSON.stringify({ id: "c1", command }));
  assert.deepEqual(JSON.parse(response.body), { ok: true, item: "sf-9" });
  assert.deepEqual(executed.at(-1), { id: "c1", command, by: "owner" });

  const refused = await post(JSON.stringify({ id: "c2", command: { type: "item.control", item: "sf-1", control: { type: "pause" } } }));
  assert.equal(refused.status, 200);
  assert.equal(JSON.parse(refused.body).error, "stale");
});

test("POST /api/commands does not pass a malformed command to the engine", async () => {
  const count = executed.length;
  const bad = [
    "{",
    "null",
    JSON.stringify({ command: { type: "work.create", factory: "f", title: "T", body: "" } }),
    JSON.stringify({ id: "x", command: { type: "work.create", factory: "f" } }),
    JSON.stringify({ id: "x", command: { type: "item.control", item: "sf-1", control: { type: "explode" } } }),
    JSON.stringify({ id: "x", command: { type: "prompt.answer", item: "sf-1", run: "r", keys: [1] } }),
    JSON.stringify({ id: "x", command: { type: "prompt.answer", item: "sf-1", run: "r", key: 1, keys: ["enter"] } }),
    JSON.stringify({ id: "x", command: { type: "prompt.answer", item: "sf-1", run: "r", keys: ["ctrl-c"] } }),
    JSON.stringify({ id: "x", command: { type: "nope" } }),
  ];
  for (const body of bad) assert.equal(JSON.parse((await post(body)).body).error, "invalid", body);
  assert.equal((await post(" ".repeat(1024 * 1024 + 1))).status, 413);
  assert.equal(executed.length, count);
});

test("prompt.answer reaches the engine with or without a key", async () => {
  for (const key of ["p1", undefined]) {
    const command: Command = { type: "prompt.answer", item: "sf-1", run: "r", key, keys: ["down", "enter"] };
    await post(JSON.stringify({ id: "p", command }));
    assert.deepEqual(executed.at(-1)!.command, JSON.parse(JSON.stringify(command)));
  }
});

test("the login code sets the cookie once, and the cookie is accepted", async () => {
  const created = await call("/api/login-codes", { method: "POST" });
  const { code } = JSON.parse(created.body);
  const first = await call(`/login?code=${code}`, { headers: { authorization: "" } });
  assert.equal(first.status, 302);
  assert.equal(first.headers.location, "/");
  assert.deepEqual(first.headers["set-cookie"], [`sf_token=${TOKEN}; Path=/; HttpOnly; SameSite=Strict`]);
  assert.equal((await call("/api/state", { headers: { authorization: "", cookie: `other=1; sf_token=${TOKEN}` } })).status, 200);

  const second = await call(`/login?code=${code}`, { headers: { authorization: "" } });
  assert.equal(second.status, 401);
  assert.equal(second.headers["set-cookie"], undefined);
  assert.equal((await call("/login")).status, 401);
  assert.equal((await call(`/login?code=${server.createLoginCode()}`)).status, 302);
});

test("static files come from webDir and nowhere else", async () => {
  assert.equal((await call("/")).body, "<p>app</p>");
  const script = await call("/assets/app.js", { headers: { authorization: "" } });
  assert.equal(script.headers["content-type"], "text/javascript; charset=utf-8");
  for (const path of ["/missing", "/assets", "/../secret.txt", "/%2e%2e%2fsecret.txt", "/..%2fsecret.txt"]) {
    assert.equal((await call(path)).status, 404, path);
  }
  assert.equal((await call("/%")).status, 400);
});

const foreign: [string, Record<string, string>, number][] = [
  ["a missing token", { authorization: "" }, 401],
  ["a wrong token", { authorization: "Bearer nope" }, 401],
  ["a foreign Origin", { origin: "http://evil.example" }, 403],
  ["a null Origin", { origin: "null" }, 403],
  ["a foreign Host", { host: "evil.example" }, 403],
  ["the name localhost as Host", { host: "localhost" }, 403],
];

for (const [name, headers, status] of foreign) {
  test(`HTTP refuses ${name}`, async () => {
    const count = executed.length;
    const body = JSON.stringify({ id: "f", command: { type: "work.create", factory: "f", title: "T", body: "" } });
    assert.equal((await call("/api/state", { headers })).status, status);
    assert.equal((await call("/api/commands", { method: "POST", headers, body })).status, status);
    assert.equal((await call("/api/login-codes", { method: "POST", headers })).status, status);
    assert.equal(executed.length, count);
  });

  test(`WebSocket refuses ${name}`, async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/live`, { headers: { ...auth, ...headers } });
    socket.on("error", () => {});
    const [, response] = await once(socket, "unexpected-response");
    assert.equal(response.statusCode, status);
    assert.equal(listeners.size, 0);
  });
}

test("the own Origin is accepted", async () => {
  assert.equal((await call("/api/state", { headers: { origin: base } })).status, 200);
});

function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/live`, { headers: { cookie: `sf_token=${TOKEN}`, origin: base } });
  const messages: Live[] = [];
  socket.on("message", (data) => messages.push(JSON.parse(String(data))));
  const received = async (count: number) => {
    while (messages.length < count) await once(socket, "message");
    return messages;
  };
  return { socket, received };
}

async function until(condition: () => boolean) {
  while (!condition()) await new Promise((done) => setTimeout(done, 5));
}

test("WS /api/live sends hello first, then changes from the engine and the views", async () => {
  // Emitted while the state for "hello" is still being read.
  onItems = () => listeners.forEach((listener) => listener({ type: "item", item: items[0]! }));
  const { socket, received } = connect();
  await received(2);
  onItems = () => {};
  viewListeners.forEach((listener) => listener({ type: "direction", item: "sf-1", direction: { todos: [], recentTools: [], denied: [] } }));
  const messages = await received(3);
  assert.deepEqual(messages.map((message) => message.type), ["hello", "item", "direction"]);
  socket.close();
  await until(() => listeners.size === 0 && viewListeners.size === 0);
});

test("a slow client is disconnected, not buffered without limit", { timeout: 10_000 }, async () => {
  const { socket, received } = connect();
  await received(1);
  socket.pause();
  const big: Live = { type: "entry", factory: "f", entry: { ...entry, text: "x".repeat(1024 * 1024) } };
  let sent = 0;
  while (listeners.size > 0 && sent < 200) {
    listeners.forEach((listener) => listener(big));
    sent++;
    await new Promise((done) => setImmediate(done));
  }
  await until(() => listeners.size === 0);
  assert.ok(sent < 100, `disconnected after ${sent} MiB`);
  socket.terminate();
});
