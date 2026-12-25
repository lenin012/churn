import { execFile, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import { promisify } from "node:util";
import { PROMPT_KEYS, type ItemControl, type ItemResponse, type StateResponse, type WorkItem } from "@sf/contracts";
import { connect } from "./client.ts";
import { print, printJson, required, type Command } from "./context.ts";

const SHOWN_ENTRIES = 20;

async function item(env: NodeJS.ProcessEnv, id: string) {
  const daemon = await connect(env);
  return { daemon, ...(await daemon.request<ItemResponse>(`/api/items/${encodeURIComponent(id)}`)) };
}

/** The factory named, else the one whose checkout holds the current directory, else the only one. */
function factoryOf({ factories }: StateResponse, named: string | undefined) {
  const here = realpathSync(".");
  const holds = (path: string) => {
    const inside = relative(realpathSync(path), here);
    return inside !== ".." && !inside.startsWith(`..${sep}`);
  };
  const found = named
    ? factories.find((factory) => factory.id === named)
    : factories.filter((factory) => holds(factory.path)).sort((a, b) => b.path.length - a.path.length)[0] ??
      (factories.length === 1 ? factories[0] : undefined);
  if (found) return found.id;
  const known = factories.map((factory) => factory.id).join(", ");
  if (!known) throw new Error("the daemon knows no factory; run `sf register` and `sf apply` in a checkout");
  throw new Error(`${named ? `there is no factory ${named}` : "say which factory with --factory"}; the factories are: ${known}`);
}

const summary = (work: WorkItem) => `${work.id}  ${work.status}  ${work.stage ?? "-"}  ${work.title}`;

function needs({ id, attention }: WorkItem): string[] {
  if (attention?.kind === "gate") {
    const protectedPaths = attention.protectedPaths.length ? [`protected paths changed: ${attention.protectedPaths.join(", ")}`] : [];
    return [attention.prompt, ...protectedPaths, `answer with: sf answer ${id} <${attention.answers.join("|")}> [note]`];
  }
  if (attention?.kind === "prompt") {
    return [`the worker needs you (${attention.promptKind}):`, attention.screen, `answer with: sf keys ${id} <key>...`];
  }
  return attention ? [`blocked: ${attention.reason}`] : [];
}

function describe({ item: work, entries, attach }: ItemResponse): string {
  return [
    summary(work),
    ...(work.worktree ? [`worktree: ${work.worktree}`] : []),
    ...(attach ? [`attach: ${attach}`] : []),
    ...needs(work),
    ...work.runs.map((run) => `run ${run.id}: ${run.result?.outcome ?? (run.endedAt ? "ended" : "running")}`),
    ...work.checks.map((check) => `check ${check.id}: ${check.status}`),
    ...entries.slice(-SHOWN_ENTRIES).map((entry) => `${entry.from}: ${entry.text}`),
  ].join("\n");
}

function control(type: "pause" | "resume" | "retry" | "cancel"): Command {
  const usage = type === "retry" ? "retry <item> [note]" : `${type} <item>`;
  return {
    usage,
    async run({ env, args: [id, ...words] }) {
      const note = words.join(" ");
      const value: ItemControl = type === "retry" && note ? { type, note } : { type };
      const daemon = await connect(env);
      await daemon.execute({ type: "item.control", item: required(id, usage), control: value });
      print(`sf: ${type} sent to ${id}`);
    },
  };
}

export const itemCommands: Record<string, Command> = {
  work: {
    usage: "work <title> [--body <text>] [--factory <id>]",
    options: { body: { type: "string" }, factory: { type: "string" } },
    async run({ env, args, flags }) {
      const title = required(args.join(" "), this.usage);
      const daemon = await connect(env);
      const factory = factoryOf(await daemon.request<StateResponse>("/api/state"), flags.factory as string | undefined);
      const { item } = await daemon.execute({ type: "work.create", factory, title, body: (flags.body as string) ?? "" });
      print(`sf: created ${item}`);
    },
  },
  ls: {
    usage: "ls [--json]",
    options: { json: { type: "boolean" } },
    async run({ env, flags }) {
      const { items } = await (await connect(env)).request<StateResponse>("/api/state");
      if (flags.json) return printJson(items);
      print(items.map((work) => summary(work) + (work.attention ? "  (needs you)" : "")).join("\n") || "sf: no work items");
    },
  },
  show: {
    usage: "show <item> [--json]",
    options: { json: { type: "boolean" } },
    async run({ env, args: [id], flags }) {
      const { daemon: _, ...response } = await item(env, required(id, this.usage));
      if (flags.json) return printJson(response);
      print(describe(response));
    },
  },
  say: {
    usage: "say <item> <text>",
    async run({ env, args: [id, ...words] }) {
      const text = required(words.join(" "), this.usage);
      const { daemon, item: work } = await item(env, required(id, this.usage));
      await daemon.execute({ type: "room.say", factory: work.factory, item: work.id, text });
      print(`sf: said in the thread of ${work.id}; \`sf show ${work.id}\` tells whether the worker got it`);
    },
  },
  answer: {
    usage: "answer <item> <answer> [note]",
    async run({ env, args: [id, answer, ...words] }) {
      const reply = required(answer, this.usage);
      const { daemon, item: work } = await item(env, required(id, this.usage));
      if (work.attention?.kind !== "gate") throw new Error(`${work.id} has no open question`);
      const note = words.join(" ");
      await daemon.execute({ type: "gate.answer", item: work.id, key: work.attention.key, answer: reply, ...(note ? { note } : {}) });
      print(`sf: answered ${work.id}: ${reply}`);
    },
  },
  keys: {
    usage: "keys <item> <key>...",
    async run({ env, args: [id, ...keys] }) {
      required(keys[0], this.usage);
      if (!keys.every((key) => PROMPT_KEYS.includes(key))) throw new Error(`the keys are ${PROMPT_KEYS.join(", ")}`);
      const { daemon, item: work } = await item(env, required(id, this.usage));
      const prompt = work.attention;
      if (prompt?.kind !== "prompt") throw new Error(`${work.id} has no open prompt`);
      await daemon.execute({ type: "prompt.answer", item: work.id, run: prompt.run, ...(prompt.key ? { key: prompt.key } : {}), keys });
      print(`sf: sent ${keys.join(" ")} to ${work.id}`);
    },
  },
  pause: control("pause"),
  resume: control("resume"),
  retry: control("retry"),
  cancel: control("cancel"),
  attach: {
    usage: "attach <item> [--json]",
    options: { json: { type: "boolean" } },
    async run({ env, args: [id], flags }) {
      const { attach } = await item(env, required(id, this.usage));
      if (!attach) throw new Error(`${id} has no running worker`);
      if (flags.json) return printJson({ attach });
      if (!process.stdout.isTTY) return print(attach);
      const [program, ...args] = attach.split(" ");
      process.exitCode = spawnSync(program!, args, { stdio: "inherit" }).status ?? 1;
    },
  },
  ui: {
    usage: "ui",
    async run({ env }) {
      const daemon = await connect(env);
      const { code } = await daemon.request<{ code: string }>("/api/login-codes", {});
      const link = `${daemon.url}/login?code=${code}`;
      try {
        await promisify(execFile)("open", [link]);
        print("sf: opened the web app");
      } catch {
        print(`sf: open this link once: ${link}`);
      }
    },
  },
};
