import { HcError, type HcDriver, type HcEvent, type HcRunRequest, type HcTerminal } from "@churn/contracts";

export function createHcStandIn(options: { firstAddress?: string } = {}) {
  const terminals = new Map<string, HcTerminal>();
  const output = new Map<string, string>();
  const calls: { method: string; terminal?: string; value?: unknown }[] = [];
  const subscriptions = new Set<{ labels: Record<string, string>; push: (event: HcEvent) => void; stop: () => void }>();
  let next = 0, closed = false;
  const copy = (terminal: HcTerminal): HcTerminal => ({ ...terminal, labels: { ...terminal.labels }, status: terminal.status && { ...terminal.status } });
  const matches = (terminal: HcTerminal, labels: Record<string, string>) => Object.entries(labels).every(([k, v]) => terminal.labels[k] === v);
  const connected = () => { if (closed) throw new HcError("disconnected", "the hc driver is closed"); };
  const get = (address: string) => { const terminal = terminals.get(address); if (!terminal) throw new HcError("not_found", address); return terminal; };
  const publish = (terminal: HcTerminal, change: string) => {
    for (const sub of subscriptions) if (matches(terminal, sub.labels)) sub.push({ type: "changed", terminal: copy(terminal), change });
  };
  const update = (address: string, changes: Partial<HcTerminal>, change: string) => {
    const terminal = { ...get(address), ...changes }; terminals.set(address, terminal); publish(terminal, change); return terminal;
  };
  const finish = (address: string, exit_code = 0) => update(address, { state: "finished", status: null, exit_code, finished_ms: Date.now() }, "finished");
  const append = (address: string, text: string) => { get(address); output.set(address, (output.get(address) ?? "") + text); };
  const driver: HcDriver = {
    async run(request: HcRunRequest) {
      connected(); calls.push({ method: "run", value: structuredClone(request) });
      if ([...terminals.values()].some((t) => t.name === request.name && t.state === "live")) throw new HcError("name_taken", request.name);
      const address = ++next === 1 && options.firstAddress ? options.firstAddress : `t${next}`;
      const terminal: HcTerminal = { address, name: request.name, labels: { ...request.labels }, cwd: request.cwd, state: "live", status: null, turn: 0, exit_code: null, keep: request.keep === true, signal: null, reason: null, created_ms: Date.now(), finished_ms: null };
      terminals.set(address, terminal); output.set(address, ""); publish(terminal, "created"); return copy(terminal);
    },
    async list(labels, options = {}) { connected(); calls.push({ method: "list", value: { labels: { ...labels }, ...options } }); return [...terminals.values()].filter((t) => (options.all || t.state === "live") && matches(t, labels)).map(copy); },
    async get(address) { connected(); const t = terminals.get(address); return t && copy(t); },
    async read(address, lines) { connected(); get(address); const text = output.get(address) ?? ""; return lines > 0 ? text.split("\n").slice(-lines - (text.endsWith("\n") ? 1 : 0)).join("\n") : text; },
    async label(address, labels) { connected(); const t = get(address); update(address, { labels: { ...t.labels, ...labels } }, "labels"); },
    async sendWhileWorking(address, text) { connected(); const t = get(address); if (t.state === "finished") throw new HcError("finished", address); if (t.status?.state === "blocked") throw new HcError("blocked", address); if (t.status?.state !== "working") throw new HcError("status_mismatch", address); calls.push({ method: "sendWhileWorking", terminal: address, value: text }); return { turn: t.turn }; },
    async keys(address, keys) { connected(); get(address); calls.push({ method: "keys", terminal: address, value: [...keys] }); },
    async interrupt(address) { connected(); get(address); calls.push({ method: "interrupt", terminal: address }); return { outcome: "sent" }; },
    async kill(address) { connected(); calls.push({ method: "kill", terminal: address }); if (get(address).state !== "finished") finish(address); },
    async rm(address) { connected(); const t = get(address); terminals.delete(address); output.delete(address); for (const sub of subscriptions) if (matches(t, sub.labels)) sub.push({ type: "removed", address }); },
    events(labels, signal) {
      return { [Symbol.asyncIterator]() {
        const queue: HcEvent[] = []; const pending: ((result: IteratorResult<HcEvent>) => void)[] = []; let ended = false;
        const stop = () => { if (ended) return; ended = true; subscriptions.delete(sub); signal.removeEventListener("abort", stop); for (const resolve of pending.splice(0)) resolve({ done: true, value: undefined }); };
        const sub = { labels: { ...labels }, stop, push(event: HcEvent) { if (ended) return; const resolve = pending.shift(); if (resolve) resolve({ done: false, value: event }); else queue.push(event); } };
        if (signal.aborted || closed) stop(); else { subscriptions.add(sub); signal.addEventListener("abort", stop); sub.push({ type: "snapshot", terminals: [...terminals.values()].filter((t) => matches(t, labels)).map(copy) }); }
        return { next(): Promise<IteratorResult<HcEvent>> { if (ended) return Promise.resolve({ done: true, value: undefined }); const value = queue.shift(); return value ? Promise.resolve({ done: false, value }) : new Promise((r) => { pending.push(r); }); }, async return() { stop(); return { done: true as const, value: undefined }; } };
      } };
    },
    async close() { closed = true; for (const sub of [...subscriptions]) sub.stop(); },
  };
  return { driver, calls, append, finish, status(address: string, state: HcTerminal["status"], turn?: number) { const t = get(address); update(address, { status: state, turn: turn ?? t.turn }, "status"); } };
}
