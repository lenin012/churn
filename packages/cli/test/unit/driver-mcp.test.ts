import assert from "node:assert/strict";
import { test } from "node:test";
import { createDriverMcpHandler } from "../../src/driver-mcp.ts";

test("driver MCP speaks JSON-RPC and validates before dispatch", async () => {
  let calls = 0;
  const project = { repo: "/project" } as Parameters<typeof createDriverMcpHandler>[0];
  const handle = createDriverMcpHandler(project, { order: (bound, args) => {
    calls++;
    assert.equal(bound, project);
    return args;
  } });
  const send = async (message: unknown) => {
    const response = await handle(JSON.stringify(message));
    return response === undefined ? undefined : JSON.parse(response);
  };
  const request = (id: unknown, method: string, params?: unknown) => ({ jsonrpc: "2.0", id, method, params });
  const initialized = await send(request(1, "initialize", { protocolVersion: "2025-03-26" }));
  assert.equal(initialized.result.protocolVersion, "2025-03-26");
  assert.deepEqual(initialized.result.capabilities, { tools: {} });
  assert.equal(await send({ jsonrpc: "2.0", method: "notifications/initialized" }), undefined);
  assert.deepEqual((await send(request("list", "tools/list"))).result.tools.map((tool: { name: string }) => tool.name),
    ["floor", "order", "request", "diff", "relay"]);
  assert.equal((await send(request(0, "ping"))).id, 0);
  assert.equal(JSON.parse((await handle("{"))!).error.code, -32700);
  assert.equal((await send({ jsonrpc: "1.0", id: 1, method: "ping" })).error.code, -32600);
  assert.equal((await send(request(2, "unknown"))).error.code, -32601);
  for (const args of [{ id: 2 }, { id: "x", repo: "/other" }, { id: "x", db: "x" }, { id: "x", command: "x" }, []]) {
    assert.equal((await send(request(3, "tools/call", { name: "order", arguments: args }))).error.code, -32602);
  }
  assert.equal((await send(request(4, "tools/call", { name: "unknown", arguments: {} }))).error.code, -32602);
  assert.equal(calls, 0);
  const result = await send(request("call", "tools/call", { name: "order", arguments: { id: "one" } }));
  assert.equal(result.id, "call");
  assert.deepEqual(JSON.parse(result.result.content[0].text), { id: "one" });
  assert.equal(calls, 1);
  assert.equal((await send(request(5, "tools/call", { name: "floor" }))).result.isError, true);
});
