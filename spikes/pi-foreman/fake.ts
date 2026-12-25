// A local OpenAI-compatible model for the experiments that are about pi, not about a model. Costs no quota.
import { createServer } from "node:http";

createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { messages } = JSON.parse(body);
  const last = messages.at(-1);
  const asked = JSON.stringify(messages.findLast((m: { role: string }) => m.role === "user")?.content);
  console.log(`request ${messages.length} messages, last ${last.role}`);
  if (asked.includes("FAIL")) return void res.writeHead(400).end('{"error":{"message":"fake model error"}}');
  if (asked.includes("SLOW")) await new Promise((done) => setTimeout(done, 3000));
  const order = asked.includes("THROW") ? "W9" : "W1";
  const delta =
    last.role !== "tool" && /THROW|MERGE/.test(asked)
      ? { tool_calls: [{ index: 0, id: "call_fake", type: "function", function: { name: "merge", arguments: JSON.stringify({ order }) } }] }
      : { content: "ok" };
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (d: object, finish: string | null) =>
    res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: d, finish_reason: finish }] })}\n\n`);
  chunk(delta, null);
  chunk({}, "tool_calls" in delta ? "tool_calls" : "stop");
  res.end("data: [DONE]\n\n");
}).listen(8765, "127.0.0.1");
