// A scripted OpenAI-compatible model on this machine, which pi or its stand-in talks to. It costs nothing.
import { accessSync, constants, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const onPath = process.env.PATH!.split(delimiter).some((dir) => {
  try {
    accessSync(join(dir, "pi"), constants.X_OK);
    return true;
  } catch {
    return false;
  }
});
export const withoutPi = onPath ? false : "pi is not installed";

const standIn = fileURLToPath(new URL("./foreman-stand-in.ts", import.meta.url));
const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export type Call = [tool: string, args: object];
/** The tool calls of one reply, or "fail" for a model error. */
export type Reply = Call[] | "fail";

/** The foreman of this process's `churn` runs is the stand-in, unless `realPi` asks for pi. */
export async function fakeModel(stateDir: string, home: string, { realPi = false } = {}) {
  // The foreman's auth.json is a link to the owner's, and pi fails on a link that leads nowhere.
  mkdirSync(join(home, ".pi/agent"), { recursive: true });
  writeFileSync(join(home, ".pi/agent/auth.json"), "{}");
  if (realPi) delete process.env.CHURN_TEST_FOREMAN_PI;
  else {
    const wrapper = join(home, "foreman-stand-in");
    writeFileSync(wrapper, `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(standIn)} "$@"\n`, { mode: 0o700 });
    process.env.CHURN_TEST_FOREMAN_PI = wrapper;
  }
  const bodies: string[] = [];
  const prompts: Record<string, string[]> = {}; // by slug
  const scripts: Record<string, (prompt: string) => Reply | Promise<Reply>> = {};
  // A slug here gets one model error once its tool calls have run, which interrupts the run.
  const failAfterTools = new Set<string>();
  let calls = 0;

  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    bodies.push(body);
    const { messages } = JSON.parse(body);
    let reply: Reply = [];
    const { content } = messages.findLast((m: { role: string }) => m.role === "user");
    const prompt: string = typeof content === "string" ? content : content.map((c: { text: string }) => c.text).join("");
    const slug = /^Work order \w+\/([\w-]+):/.exec(prompt)?.[1] ?? "";
    // After its tool results, the model says it is done.
    if (messages.at(-1).role !== "tool") {
      (prompts[slug] ??= []).push(prompt);
      reply = (await scripts[slug]?.(prompt)) ?? [];
    } else if (failAfterTools.delete(slug)) {
      reply = "fail";
    }
    if (reply === "fail") return void res.writeHead(400).end('{"error":{"message":"fake model error"}}');

    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null) =>
      res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    const toolCalls = reply.map(([name, args], index) => ({
      index,
      id: `call_${++calls}`,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    }));
    chunk(toolCalls.length ? { tool_calls: toolCalls } : { content: "That is all." }, null);
    chunk({}, toolCalls.length ? "tool_calls" : "stop");
    const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_tokens_details: { cached_tokens: 40 } };
    res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [], usage })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  server.unref();

  const { port } = server.address() as AddressInfo;
  const provider = { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "none", models: [{ id: "fake" }] };
  mkdirSync(join(stateDir, "pi-agent"), { recursive: true });
  writeFileSync(join(stateDir, "pi-agent/models.json"), JSON.stringify({ providers: { fake: provider } }));
  return { bodies, prompts, scripts, failAfterTools };
}
