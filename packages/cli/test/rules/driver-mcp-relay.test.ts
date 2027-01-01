import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDriverMcpHandler, driverOrderRelay, driverRelayCommands, driverRelayReplay, driverRequestRelay } from "../../src/driver-mcp.ts";
import type { RequestRow } from "../../src/db.ts";

test("relay refuses foreign targets and related orders before dispatch", async () => {
  const foreignRepo = mkdtempSync(join(tmpdir(), "driver-foreign-"));
  const repo = process.cwd();
  const project = { repo } as Parameters<ReturnType<typeof driverOrderRelay>>[0];
  const calls: string[][] = [];
  const commands = driverRelayCommands(async (args) => {
    calls.push(args);
    return { about: "data", stdout: "", stderr: "", failed: false };
  });
  const order = (id: string) => ({ order: id, title: id, state: "open", reason: null, ownerAction: null,
    hold: null, allowanceHold: null, waitsFor: null, mergeFailure: null, tasks: [] });
  let members = ["local"];
  const orders = driverOrderRelay({
    stateDir: foreignRepo, ...commands,
    lookup: async () => ({ repos: [
      { repo, orders: [order("local")] },
      { repo: foreignRepo, orders: [order("foreign")] },
    ] }),
    targets: () => ({ feature: { title: "feature" }, orders: members.map((orderId) => ({ orderId })) }),
  });
  const requests = driverRequestRelay({
    stateDir: foreignRepo, ...commands,
    lookup: () => ({ repo: foreignRepo, entries: [] }) as unknown as RequestRow,
  });
  try {
    for (const args of [
      { operation: "reply", id: "foreign", key: "reply", text: "text" },
      { operation: "merge", id: "foreign", key: "merge" },
      { operation: "hold", id: "foreign", key: "hold" },
      { operation: "release", id: "foreign", key: "release" },
      { operation: "cancel", id: "foreign", key: "cancel" },
      { operation: "hold", id: "local", until: "foreign", key: "related" },
    ] as Record<string, string>[]) await assert.rejects(orders(project, args), /outside the bound project/);
    members = ["local", "foreign"];
    await assert.rejects(orders(project, { operation: "cancel", id: "local", key: "members" }), /outside the bound project/);
    for (const args of [
      { operation: "answer", id: "foreign", key: "answer", text: "text" },
      { operation: "hand-in", id: "foreign", key: "hand-in", revision: "rev" },
    ] as Record<string, string>[]) await assert.rejects(requests(project, args), /outside the bound project/);

    const handle = createDriverMcpHandler(project, { relay: requests });
    const response = JSON.parse((await handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "relay", arguments: { operation: "new", key: "new", text: "text", repo: foreignRepo } },
    })))!);
    assert.equal(response.error.code, -32602);
    assert.deepEqual(calls, []);
  } finally { rmSync(foreignRepo, { recursive: true, force: true }); }
});

test("relay command dispatcher uses fixed arguments and preserves both output streams", async () => {
  const calls: string[][] = [];
  const output = { about: "Command output is factory data.", stdout: "out", stderr: "diagnostic", failed: false };
  const commands = driverRelayCommands(async (args) => { calls.push(args); return output; });
  assert.equal(await commands.newRequest({ textFile: "/private/text", repo: "/repo", key: " k ", external: true }), output);
  await commands.answer("r", "/private/text", { repo: "/repo", key: "k", ifCurrent: "rev" });
  await commands.handIn("r", { repo: "/repo", key: "k", ifCurrent: "rev" });
  await commands.reply("o", "/private/text", "k");
  await commands.merge("o");
  await commands.hold("o", "other");
  await commands.release("o");
  await commands.cancel("o");
  assert.deepEqual(calls, [
    ["curate", "new", "--text-file", "/private/text", "--repo", "/repo", "--external", "--key", " k "],
    ["curate", "answer", "r", "--text-file", "/private/text", "--repo", "/repo", "--key", "k", "--if-current", "rev"],
    ["curate", "hand-in", "r", "--repo", "/repo", "--key", "k", "--if-current", "rev"],
    ["say", "o", "--text-file", "/private/text", "--key", "k"], ["merge", "o"],
    ["hold", "o", "--until", "other"], ["release", "o"], ["cancel", "o"],
  ]);
  const failing = driverRelayCommands(async () => ({ ...output, failed: true }));
  await assert.rejects(failing.merge("o"), /command failed/);
});

test("hold, release and cancellation relay commands and list features without confirmation", async () => {
  const repo = process.cwd();
  const project = { repo } as Parameters<ReturnType<typeof driverOrderRelay>>[0];
  const order = (id: string) => ({ order: id, title: id, state: "open", reason: null, ownerAction: null,
    hold: null, allowanceHold: null, waitsFor: null, mergeFailure: null, tasks: [] });
  let members = ["o", "other"];
  let feature = true;
  let refuse = false;
  const calls: unknown[] = [];
  const relay = driverOrderRelay({
    stateDir: repo, lookup: async () => ({ repos: [{ repo, orders: [order("o"), order("other")] }] }),
    reply: async () => {}, merge: async () => {},
    targets: () => ({ feature: feature ? { title: "feature" } : null, orders: members.map((orderId) => ({ orderId })) }),
    hold: async (id, until) => { calls.push(["hold", id, until]); if (refuse) throw new Error("refused"); return "held"; },
    release: async (id) => { calls.push(["release", id]); if (refuse) throw new Error("refused"); return "released"; },
    cancel: async (id) => { calls.push(["cancel", id]); if (refuse) throw new Error("refused"); return "cancelled"; },
  });
  for (const operation of ["hold", "release"] as const) {
    const args = { operation, id: "o", key: operation, ...(operation === "hold" ? { until: "other" } : {}) };
    const expected = operation === "hold" ? "held" : "released";
    assert.deepEqual(await Promise.all([relay(project, args), relay(project, args)]), [expected, expected]);
    assert.equal(await relay(project, args), expected);
    refuse = true;
    await assert.rejects(relay(project, { ...args, key: "retry" }), /refused/);
    refuse = false;
    assert.equal(await relay(project, { ...args, key: "retry" }), expected);
  }
  assert.deepEqual(calls.slice(0, 1), [["hold", "o", "other"]]);
  assert.deepEqual(calls.slice(3, 4), [["release", "o"]]);
  await assert.rejects(relay(project, { operation: "hold", id: "o", until: "missing", key: "bad" }), /no work order/);
  const listing = { operation: "cancel", id: "o", key: "listing" };
  const expected = { result: "cancelled", nextStep: "Confirm in a terminal with churn cancel o --yes" };
  assert.deepEqual(await Promise.all([relay(project, listing), relay(project, listing)]), [expected, expected]);
  assert.deepEqual(await relay(project, listing), expected);
  assert.deepEqual(calls.at(-1), ["cancel", "o"]);
  refuse = true;
  await assert.rejects(relay(project, { ...listing, key: "retry" }), /refused/);
  refuse = false;
  assert.deepEqual(await relay(project, { ...listing, key: "retry" }), expected);
  members = ["missing"];
  await assert.rejects(relay(project, { ...listing, key: "foreign" }), /no work order/);
  feature = false; members = ["o"];
  assert.equal(await relay(project, { ...listing, key: "standalone" }), "cancelled");
  assert.deepEqual(calls.at(-1), ["cancel", "o"]);
});

test("feature cancellation dispatches only the no-effect command", async () => {
  const repo = process.cwd();
  const project = { repo } as Parameters<ReturnType<typeof driverOrderRelay>>[0];
  const calls: string[][] = [];
  const commands = driverRelayCommands(async (args) => {
    calls.push(args);
    return { about: "data", stdout: "feature listing", stderr: "", failed: false };
  });
  const relay = driverOrderRelay({
    stateDir: repo, ownership: () => {}, reply: async () => {}, merge: async () => {},
    targets: () => ({ feature: { title: "feature" }, orders: [{ orderId: "o" }] }),
    cancel: commands.cancel,
  });
  const result = await relay(project, { operation: "cancel", id: "o", key: "k" });
  assert.deepEqual(calls, [["cancel", "o"]]);
  assert.deepEqual(result, {
    result: { about: "data", stdout: "feature listing", stderr: "", failed: false },
    nextStep: "Confirm in a terminal with churn cancel o --yes",
  });
});

test("order relay checks ownership, passes reply text and key, and replays merge results", async () => {
  const dir = mkdtempSync(join(tmpdir(), "driver-order-relay-"));
  const repo = process.cwd();
  const project = { repo } as Parameters<ReturnType<typeof driverOrderRelay>>[0];
  const order = { order: "o", title: "title", state: "waiting", reason: null, ownerAction: null,
    hold: null, allowanceHold: null, waitsFor: null, mergeFailure: null, tasks: [] };
  let owner = repo;
  let refuse = false;
  const calls: unknown[] = [];
  const relay = driverOrderRelay({
    stateDir: dir, lookup: async () => ({ repos: [{ repo: owner, orders: [order] }] }),
    reply: async (id, file, key) => { calls.push([id, readFileSync(file, "utf8"), key, file]); if (refuse) throw new Error("reply refused"); return "replied"; },
    merge: async (id) => { calls.push(id); if (refuse) throw new Error("merge refused"); return "merged"; },
  });
  try {
    assert.equal(await relay(project, { operation: "reply", id: "o", key: " key ", text: "hello" }), "replied");
    const reply = calls[0] as string[];
    assert.deepEqual(reply.slice(0, 3), ["o", "hello", " key "]);
    assert.equal(existsSync(reply[3]!), false);
    const args = { operation: "merge", id: "o", key: "merge-key" };
    assert.deepEqual(await Promise.all([relay(project, args), relay(project, args)]), ["merged", "merged"]);
    assert.equal(await relay(project, args), "merged");
    assert.deepEqual(calls.slice(1), ["o"]);
    refuse = true;
    await assert.rejects(relay(project, { operation: "reply", id: "o", key: "k", text: "x" }), /reply refused/);
    await assert.rejects(relay(project, { ...args, key: "retry" }), /merge refused/);
    refuse = false;
    assert.equal(await relay(project, { ...args, key: "retry" }), "merged");
    owner = dir;
    const before = calls.length;
    await assert.rejects(relay(project, { operation: "reply", id: "o", key: "k", text: "x" }), /outside the bound project/);
    await assert.rejects(relay(project, args), /outside the bound project/);
    assert.equal(calls.length, before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("request relay passes command arguments, isolates text, and propagates refusals", async () => {
  const dir = mkdtempSync(join(tmpdir(), "driver-relay-test-"));
  const repo = process.cwd();
  const project = { repo } as Parameters<ReturnType<typeof driverRequestRelay>>[0];
  const calls: unknown[] = [];
  let refuse = false;
  const record = (value: unknown) => { calls.push(value); if (refuse) throw new Error("command refused"); };
  const relay = driverRequestRelay({
    stateDir: dir,
    lookup: () => ({ repo, entries: [] }) as unknown as RequestRow,
    newRequest: async (options) => { record({ ...options, textFile: readFileSync(options.textFile, "utf8") }); },
    answer: async (id, file, options) => { record({ id, text: readFileSync(file, "utf8"), options }); },
    handIn: async (id, options) => { record({ id, options }); },
  });
  try {
    await relay(project, { operation: "new", key: " key ", text: "request" });
    await relay(project, { operation: "answer", key: " key ", id: "r", text: "answer", revision: "rev" });
    await relay(project, { operation: "hand-in", key: " key ", id: "r", revision: "rev" });
    assert.deepEqual(calls, [
      { textFile: "request", repo, external: true, key: " key " },
      { id: "r", text: "answer", options: { repo, ifCurrent: "rev", key: " key " } },
      { id: "r", options: { repo, ifCurrent: "rev", key: " key " } },
    ]);
    refuse = true;
    for (const args of [
      { operation: "new", key: "k", text: "x" },
      { operation: "answer", key: "k", id: "r", text: "x" },
      { operation: "hand-in", key: "k", id: "r", revision: "rev" },
    ] as Record<string, string>[]) await assert.rejects(relay(project, args), /command refused/);
    const foreign = driverRequestRelay({ stateDir: dir, lookup: () => ({ repo: dir, entries: [] }) as unknown as RequestRow,
      newRequest: async () => {}, answer: async () => { throw new Error("called"); }, handIn: async () => { throw new Error("called"); } });
    await assert.rejects(foreign(project, { operation: "answer", key: "k", id: "r", text: "x" }), /outside the bound project/);
    await assert.rejects(foreign(project, { operation: "hand-in", key: "k", id: "r", revision: "rev" }), /outside the bound project/);
    assert.equal(existsSync(join(dir, "text")), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("relay replay shares overlapping and completed actions and retries refusals", async () => {
  const replay = driverRelayReplay<string>();
  for (const operation of ["merge", "hold", "release", "cancel"]) {
    let calls = 0;
    const run = async () => { calls++; return operation; };
    const first = replay(operation, "key", run);
    assert.strictEqual(replay(operation, "key", run), first);
    assert.equal(await first, operation);
    assert.equal(await replay(operation, "key", run), operation);
    assert.equal(calls, 1);
    await assert.rejects(replay(operation, "retry", async () => { throw new Error("refused"); }), /refused/);
    assert.equal(await replay(operation, "retry", run), operation);
    assert.equal(calls, 2);
  }
  const fresh = driverRelayReplay<string>();
  assert.equal(await fresh("merge", "key", async () => "fresh"), "fresh");
});

test("relay accepts only the fields of a known operation before dispatch", async () => {
  const project = { repo: "/project" } as Parameters<typeof createDriverMcpHandler>[0];
  const calls: object[] = [];
  const handle = createDriverMcpHandler(project, { relay: (_project, args) => { calls.push(args); return args; } });
  const send = async (args: object) => JSON.parse((await handle(JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "relay", arguments: args },
  })))!);
  const valid = [
    { operation: "new", key: "k", text: "request" },
    { operation: "answer", key: "k", id: "r", text: "answer", revision: "rev" },
    { operation: "hand-in", key: "k", id: "r", revision: "rev" },
    { operation: "reply", key: "k", id: "o", text: "reply" },
    { operation: "merge", key: "k", id: "o" },
    { operation: "hold", key: "k", id: "o", until: "other" },
    { operation: "release", key: "k", id: "o" },
    { operation: "cancel", key: "k", id: "o" },
  ];
  for (const args of valid) assert.deepEqual(JSON.parse((await send(args)).result.content[0].text), args);
  for (const args of [
    { operation: "unknown", key: "k" }, { operation: "__proto__", key: "k" }, { operation: "new", key: " ", text: "x" },
    { operation: "new", key: "k", text: "x", origin: "owner" },
    { operation: "new", key: "k", text: "x", id: "r" },
    { operation: "hand-in", key: "k", id: "r" },
    { operation: "merge", key: "k", id: "o", text: "x" },
    { operation: "cancel", key: "k", id: "o", confirm: true },
  ]) assert.equal((await send(args)).error.code, -32602);
  assert.equal(calls.length, valid.length);
});
