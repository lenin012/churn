import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { HcError, type HcDriver, type HcEvent, type HcTerminal } from "@churn/contracts";

const RESTART_MS = 250;
const KILL_POLL_MS = 50;

type Message = {
  id?: number;
  method?: string;
  params?: any;
  result?: any;
  error?: { message: string; data?: { kind?: string } };
};

export function createHcDriver(
  options: {
    command?: string[];
    // The whole environment of `hc connect`: for only another session, pass { ...process.env, HC_SESSION: "x" }.
    env?: NodeJS.ProcessEnv;
  } = {},
): HcDriver {
  const command = options.command ?? ["hc", "connect"];
  const closing = new AbortController();
  const calls = openCalls(command, options.env, closing.signal);
  const onTerminal = <T>(method: string, terminal: string, params: object = {}) =>
    calls<T>(method, { terminal, ...params });

  return {
    run: ({ command: program, ...request }) =>
      calls<HcTerminal>("terminal.run", {
        ...request,
        ...program,
        no_parent: true,
        no_notify: true,
      }),
    list: async (labels, { all = false } = {}) =>
      (await calls<{ terminals: HcTerminal[] }>("terminal.list", { labels, all })).terminals,
    get: async (terminal) => {
      try {
        return await onTerminal<HcTerminal>("terminal.get", terminal);
      } catch (error) {
        if (error instanceof HcError && error.kind === "not_found") return undefined;
        throw error;
      }
    },
    read: async (terminal, lines) =>
      (await onTerminal<{ text: string }>("terminal.read", terminal, { lines })).text,
    label: async (terminal, labels) => {
      await onTerminal("terminal.label", terminal, { labels });
    },
    sendWhileWorking: async (terminal, text) => {
      const { turn } = await onTerminal<{ turn: number }>("terminal.send", terminal, { text, if: "working" });
      return { turn };
    },
    keys: async (terminal, keys) => {
      await onTerminal("terminal.keys", terminal, { keys });
    },
    interrupt: async (terminal) => {
      const { outcome } = await onTerminal<{ outcome: string }>("terminal.interrupt", terminal);
      return { outcome };
    },
    kill: async (terminal) => {
      // terminal.kill reports what it saw, which may be a program that has not ended yet.
      let { state } = await onTerminal<HcTerminal>("terminal.kill", terminal);
      while (state !== "finished") {
        await sleep(KILL_POLL_MS);
        ({ state } = await onTerminal<HcTerminal>("terminal.get", terminal));
      }
    },
    rm: async (terminal) => {
      await onTerminal("terminal.rm", terminal);
    },
    events: (labels, signal) =>
      subscribe(command, options.env, labels, AbortSignal.any([signal, closing.signal])),
    close: async () => closing.abort(),
  };
}

function connect([file, ...args]: string[], env: NodeJS.ProcessEnv | undefined) {
  const child = (() => {
    try {
      return spawn(file, args, { env, stdio: ["pipe", "pipe", "inherit"] });
    } catch (error) {
      throw new HcError("disconnected", `cannot start ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  })();
  const lines = createInterface({ input: child.stdout ?? new PassThrough() });
  let started = false;
  const startup = new Promise<HcError | undefined>((resolve) => {
    child.once("spawn", () => { started = true; resolve(undefined); });
    lines.once("line", () => { started = true; resolve(undefined); });
    child.on("error", (error) => {
      if (!started) {
        resolve(new HcError("disconnected", `cannot start ${file}: ${error.message}`));
        lines.close();
      }
    });
  });
  child.stdin?.on("error", () => {});
  const write = (id: number, method: string, params: object) =>
    child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return { child, lines, write, startup };
}

/** A call is never retried: hc may have acted on it before the connection ended. */
function openCalls(command: string[], env: NodeJS.ProcessEnv | undefined, closed: AbortSignal) {
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  let connection: ReturnType<typeof connect> | undefined;
  let restartDelay: Promise<void> | undefined;
  let lastId = 0;

  function start() {
    const opened = connect(command, env);
    opened.lines.on("line", (line) => {
      const reply: Message = JSON.parse(line);
      const call = pending.get(reply.id!);
      if (!call) return;
      pending.delete(reply.id!);
      if (reply.error) call.reject(new HcError(reply.error.data?.kind ?? "rpc", reply.error.message));
      else call.resolve(reply.result);
    });
    opened.lines.on("close", async () => {
      const failure = await opened.startup;
      connection = undefined;
      if (!closed.aborted) restartDelay = sleep(RESTART_MS);
      for (const call of pending.values()) call.reject(failure ?? new HcError("disconnected", "hc connect ended"));
      pending.clear();
    });
    return opened;
  }

  closed.addEventListener("abort", () => connection?.child.stdin?.end());

  return async <T>(method: string, params: object): Promise<T> => {
    await restartDelay;
    if (closed.aborted) throw new HcError("disconnected", "the hc driver is closed");
    connection ??= start();
    return new Promise<T>((resolve, reject) => {
      pending.set(++lastId, { resolve, reject });
      connection!.write(lastId, method, params);
    });
  };
}

// A subscribed connection answers no further requests, so each subscription gets its own.
async function* subscribe(
  command: string[],
  env: NodeJS.ProcessEnv | undefined,
  labels: Record<string, string>,
  signal: AbortSignal,
): AsyncGenerator<HcEvent> {
  while (!signal.aborted) {
    const { child, lines, write, startup } = connect(command, env);
    const stop = () => child.kill();
    signal.addEventListener("abort", stop);
    const terminals = new Map<string, HcTerminal>();
    let seq = 0;
    try {
      write(1, "events.subscribe", { labels });
      const reader = lines[Symbol.asyncIterator]();
      let next = reader.next();
      const failure = await startup;
      if (failure) throw failure;
      for (let item = await next; !item.done; item = await next) {
        const line = item.value;
        next = reader.next();
        if (signal.aborted) return;
        const message: Message = JSON.parse(line);
        // `missed` means this reader fell behind; its params are a fresh snapshot.
        const snapshot = message.method === "missed" ? message.params : message.result;
        if (snapshot) {
          seq = snapshot.seq;
          terminals.clear();
          for (const terminal of snapshot.terminals) terminals.set(terminal.address, terminal);
          yield { type: "snapshot", terminals: snapshot.terminals };
        } else if (message.method === "event") {
          if (message.params.seq <= seq) continue;
          const update = merge(terminals, message.params);
          if (update === "resubscribe") break;
          if (update) yield update;
        } else if (message.method !== "heartbeat") {
          break;
        }
      }
    } finally {
      signal.removeEventListener("abort", stop);
      child.kill();
    }
    await sleep(RESTART_MS, undefined, { signal }).catch(() => {});
  }
}

/** "resubscribe" for anything we cannot apply, so that a new snapshot states the truth. */
function merge(
  terminals: Map<string, HcTerminal>,
  { type, terminal: address, data }: { type: string; terminal: string; data: any },
): HcEvent | "resubscribe" | undefined {
  // These change nothing in HcTerminal.
  if (["title", "foreground", "size"].includes(type)) return;
  if (type === "removed") {
    terminals.delete(address);
    return { type: "removed", address };
  }

  const known = terminals.get(address);
  let terminal: HcTerminal;
  if (type === "created") terminal = data;
  else if (!known) return "resubscribe";
  else if (type === "status") terminal = { ...known, status: data.status };
  // `data.state` here is the status word, not the terminal's live or finished state.
  else if (type === "turn") terminal = { ...known, turn: data.turn };
  else if (type === "labels") terminal = { ...known, labels: data.labels };
  else if (type === "keep") terminal = { ...known, keep: data.keep };
  else if (type === "finished") terminal = { ...known, ...data, state: "finished", status: null };
  else return "resubscribe";

  terminals.set(address, terminal);
  return { type: "changed", terminal, change: type };
}
