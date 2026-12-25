import { createInterface } from "node:readline";

const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize")
    send(id, {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "spike", version: "0" },
    });
  else if (method === "tools/list")
    send(id, { tools: [{ name: "spike_ping", description: "Returns a fixed string.", inputSchema: { type: "object", properties: {} } }] });
  else if (method === "tools/call") send(id, { content: [{ type: "text", text: "PONG-7f3a" }] });
  else send(id, {});
});
