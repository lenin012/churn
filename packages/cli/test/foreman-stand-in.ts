// Takes pi's place in an isolated test: it takes pi's arguments, loads the real extension, and talks to the fake model.
// It costs a fraction of what starting pi does.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface Tool {
  name: string;
  description: string;
  parameters: object;
  execute(callId: string, params: unknown): Promise<{ content: { type: "text"; text: string }[]; terminate?: boolean }>;
}

const args = process.argv.slice(2);
const values = (flag: string) => args.flatMap((arg, i) => (arg === flag ? [args[i + 1]!] : []));
const value = (flag: string) => values(flag)[0]!;

const registry = new Map<string, Tool>();
const handlers: Record<string, ((event: object, ctx: object) => void)[]> = {};
const { default: load } = await import(pathToFileURL(resolve(value("-e"))).href);
load({
  registerTool: (tool: Tool) => registry.set(tool.name, tool),
  on: (name: string, handler: (event: object, ctx: object) => void) => (handlers[name] ??= []).push(handler),
});
const tools = new Map(value("--tools").split(",").flatMap((name) => {
  const tool = registry.get(name);
  return tool ? [[name, tool] as const] : [];
}));

const [provider, ...rest] = value("--model").split("/");
const model = { provider: provider!, id: rest.join("/") };
const { providers } = JSON.parse(readFileSync(join(value("--agent-dir"), "models.json"), "utf8"));
const { baseUrl } = providers[model.provider];

const session = join(value("--session-dir"), `${value("--session-id")}.stand-in.json`);
const history: object[] = existsSync(session) ? JSON.parse(readFileSync(session, "utf8")) : [];
const remember = (message: object) => {
  history.push(message);
  mkdirSync(value("--session-dir"), { recursive: true });
  writeFileSync(session, JSON.stringify(history));
};

const emit = (content: object[], stopReason: string, usage: object, errorMessage?: string) =>
  console.log(JSON.stringify({
    type: "message_end",
    message: { role: "assistant", model: model.id, content, stopReason, errorMessage, usage },
  }));
const noUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

/** One reply of the model, from its stream. */
async function ask() {
  const system = [value("--system-prompt"), ...values("--append-system-prompt")].filter(Boolean).join("\n\n");
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: model.id,
      stream: true,
      messages: [{ role: "system", content: system }, ...history],
      tools: [...tools.values()].map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } })),
    }),
  });
  if (!response.ok) return { error: `${response.status} ${await response.text()}` };

  let text = "";
  let finish = "";
  let usage = noUsage;
  const calls: { id: string; name: string; arguments: string }[] = [];
  for (const line of (await response.text()).split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
    const chunk = JSON.parse(line.slice("data: ".length));
    if (chunk.usage) {
      const { prompt_tokens: prompt, completion_tokens: output, prompt_tokens_details: details } = chunk.usage;
      const cacheRead = details?.cached_tokens ?? 0;
      usage = { input: prompt - cacheRead, cacheRead, cacheWrite: 0, output };
    }
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    finish = choice.finish_reason ?? finish;
    text += choice.delta.content ?? "";
    for (const part of choice.delta.tool_calls ?? []) {
      const call = (calls[part.index] ??= { id: "", name: "", arguments: "" });
      call.id += part.id ?? "";
      call.name += part.function?.name ?? "";
      call.arguments += part.function?.arguments ?? "";
    }
  }
  return { text, finish, usage, calls };
}

/** Runs one call, and tells the extension of it as pi does. */
async function run({ id, name, arguments: json }: { id: string; name: string; arguments: string }) {
  let params: unknown;
  let result: { content: { type: "text"; text: string }[]; terminate?: boolean };
  let isError = false;
  const fail = (text: string) => {
    isError = true;
    return { content: [{ type: "text" as const, text }] };
  };
  try {
    params = JSON.parse(json || "{}");
  } catch {
    params = json;
  }
  for (const handler of handlers.tool_execution_start ?? []) handler({ toolCallId: id, toolName: name, args: params }, { model });
  try {
    const tool = tools.get(name);
    result = tool ? await tool.execute(id, params) : fail(`Tool ${name} not found`);
  } catch (error) {
    result = fail((error as Error).message);
  }
  const end = { toolCallId: id, toolName: name, result: { content: result.content }, isError };
  for (const handler of handlers.tool_execution_end ?? []) handler(end, { model });
  remember({ role: "tool", tool_call_id: id, content: result.content.map((part) => part.text).join("") });
  return result.terminate === true;
}

remember({ role: "user", content: args.at(-1)! });
for (;;) {
  const reply = await ask();
  if ("error" in reply) {
    emit([], "error", noUsage, reply.error);
    break;
  }
  const { text, finish, usage, calls } = reply;
  emit(
    [
      ...(text ? [{ type: "text", text }] : []),
      ...calls.map((call) => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.arguments })),
    ],
    calls.length ? "toolUse" : finish === "length" ? "length" : "stop",
    usage,
  );
  remember({
    role: "assistant",
    content: text,
    ...(calls.length && {
      tool_calls: calls.map(({ id, name, arguments: json }) => ({ id, type: "function", function: { name, arguments: json } })),
    }),
  });
  if (!calls.length) break;
  const ends: boolean[] = [];
  for (const call of calls) ends.push(await run(call));
  // As in pi, the run ends when every call of the reply asks for that.
  if (ends.every(Boolean)) break;
}
