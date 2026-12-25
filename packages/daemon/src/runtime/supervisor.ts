import type {
  CheckRecord,
  Effects,
  Engine,
  FactoryDefinition,
  HcEvent,
  HcTerminal,
  ItemId,
  RunRecord,
  WorkItem,
} from "@sf/contracts";
import { setupChecks } from "@sf/engine";
import { readDefinition, readResult } from "@sf/journal";
import { promptOf, SCREEN_LINES, type Context } from "./context.ts";
import { saveCheckLog } from "./effects.ts";

/** The line and limit of a check record, as the engine chooses them. */
/** hc's reasons for a program that did not end by itself. */
const LOST_BY_HC = ["holder_lost", "stopped_by_restart", "server_stop", "host_shutdown"];

function checkCommand(definition: FactoryDefinition, check: string) {
  const setup = setupChecks(definition)[check];
  if (setup) return setup;
  const { run, timeoutMinutes } = definition.checks[check]!;
  return { line: run, timeoutMinutes };
}

export interface Supervisor {
  /** Items whose worker has the turn now. */
  working(): ItemId[];
  /** Compares what the ledger expects with what exists (ADR 0016). */
  compare(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Steps 2 to 4 of ADR 0016: subscribes to hc, compares, calls `engine.resume()`, sends what was
 * missed, and goes on watching. It returns once the engine runs.
 */
export async function startSupervisor(
  context: Context,
  engine: Engine,
  effects: Effects,
  onCompare: () => Promise<void> = async () => {},
): Promise<Supervisor> {
  const { hc, paths, timing, log, stopped } = context;
  const abort = new AbortController();
  const timers = new Map<string, NodeJS.Timeout>();
  const sent = new Set<string>(); // signals
  const noted = new Map<string, string>(); // address -> the last thing told to noteWorker
  const states = new Map<string, string>(); // address -> the last status journalled
  const finishedTurn = new Set<string>(); // addresses seen "done"
  const working = new Map<string, ItemId>(); // address -> item
  const reported = new Set<string>(); // terminals of closed items
  let held: (() => Promise<unknown>)[] | undefined = [];

  // `signal` and `noteWorker` start the engine's scheduling, so both wait for resume (ADR 0016).
  const tell = async (call: () => Promise<unknown>) => {
    if (held) held.push(call);
    else await call();
  };

  // One thing at a time, so that two events cannot both act on the state above.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (work: () => Promise<unknown>) => {
    const turn = queue.then(async () => {
      if (!abort.signal.aborted) await work();
    });
    queue = turn.catch((error) => log(error instanceof Error ? error.message : String(error)));
    return queue as Promise<void>;
  };

  function later(key: string, ms: number, work: () => Promise<unknown>) {
    if (timers.has(key)) return;
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        void enqueue(work);
      }, ms),
    );
  }

  async function signalRun(item: ItemId, run: RunRecord, launch: number, ended: "reported" | "no_report" | "lost") {
    const key = `${run.id}#${launch}`;
    if (sent.has(key)) return;
    await tell(async () => {
      await engine.signalRun(item, { runId: run.id, launch, ended });
      sent.add(key);
    });
  }

  async function worker(terminal: HcTerminal, item: WorkItem) {
    const { address, labels } = terminal;
    const launch = Number(labels["sf.launch"]);
    const run = item.runs.at(-1);
    // Only the latest launch of the latest run, while it has not ended.
    if (!run || run.id !== labels["sf.run"] || run.endedAt || launch < run.launch) return;
    const state = terminal.state === "live" ? terminal.status?.state : undefined;
    if (state === "working") finishedTurn.delete(address);
    if (state === "working") working.set(address, item.id);
    else working.delete(address);
    const result = () => readResult(paths, run.id);

    if (terminal.state === "finished") {
      if (await result()) await signalRun(item.id, run, launch, "reported");
      else if (!stopped.has(address)) await signalRun(item.id, run, launch, "lost");
      return;
    }

    if (state && states.get(address) !== state) {
      states.set(address, state);
      const kind = terminal.status!.kind;
      await context.journal.append(item.id, {
        v: 1,
        at: new Date().toISOString(),
        key: `worker:${run.id}#${launch}:${terminal.turn}:${state}`,
        type: "worker.status",
        run: run.id,
        state,
        ...(kind ? { kind } : {}),
        turn: terminal.turn,
      });
    }

    if (state === "working") {
      if (noted.get(address) === "working") return;
      return tell(async () => {
        await engine.noteWorker(item.id, run.id);
        noted.set(address, "working");
      });
    }
    if (state === "done") {
      if (terminal.turn === 0) return;
      finishedTurn.add(address);
      if (await result()) return signalRun(item.id, run, launch, "reported");
      later(`report:${address}`, timing.noReportMs, async () => {
        const now = await hc.get(address);
        if (now?.state !== "live" || now.status?.state !== "done") return;
        await signalRun(item.id, run, launch, (await result()) ? "reported" : "no_report");
      });
      return;
    }

    // Interrupted after it reported: there is nothing to ask the owner.
    if (state === "idle" && terminal.turn > 0 && (await result())) return signalRun(item.id, run, launch, "reported");

    const prompt = promptOf(terminal);
    if (!prompt) return;
    if (prompt.kind === "interrupted" && finishedTurn.has(address)) return;
    if (prompt.kind === "not_started") {
      const wait = terminal.created_ms + timing.notStartedMs - Date.now();
      if (wait > 0) {
        return later(`start:${address}`, wait, async () => {
          const now = await hc.get(address);
          if (now) await evaluate(now);
        });
      }
    }
    // Told again when the item lost the attention, for example because it was not yet running.
    if (noted.get(address) === prompt.key && item.attention?.kind === "prompt") return;
    const screen = await hc.read(address, SCREEN_LINES);
    await tell(async () => {
      await engine.noteWorker(item.id, run.id, { ...prompt, screen });
      noted.set(address, prompt.key);
    });
  }

  async function check(terminal: HcTerminal, item: WorkItem) {
    const { address, labels, created_ms, finished_ms } = terminal;
    const id = labels["sf.check"]!;
    if (item.checks.find((record) => record.id === id)?.status !== "running" || sent.has(id)) return;
    const limit = Number(labels["sf.timeout"]) * 60_000;

    if (terminal.state === "live") {
      const wait = created_ms + limit - Date.now();
      if (wait > 0) {
        return later(`check:${address}`, wait, async () => {
          const now = await hc.get(address);
          if (now) await evaluate(now);
        });
      }
      await hc.kill(address);
      const ended = await hc.get(address);
      if (ended) await check(ended, item);
      return;
    }

    // Not a result of the check. Once removed it is missing, and the next comparison runs it again.
    if (LOST_BY_HC.includes(terminal.reason!)) return hc.rm(address);

    await saveCheckLog(context, terminal);
    // Judged by the time it took, so that a restart between the kill and the signal changes nothing.
    const status = finished_ms! - created_ms >= limit ? "timed_out" : terminal.exit_code === 0 ? "passed" : "failed";
    await tell(async () => {
      await engine.signalCheck(item.id, {
        id,
        status,
        ...(terminal.exit_code === null ? {} : { exitCode: terminal.exit_code }),
      });
      sent.add(id);
    });
  }

  async function evaluate(terminal: HcTerminal, items?: Map<ItemId, WorkItem>) {
    const { "sf.item": id, "sf.kind": kind } = terminal.labels;
    if (!id || !kind || context.cleaning.has(id)) return;
    const item = items ? items.get(id) : await engine.item(id);
    if (!item || item.status === "done" || item.status === "cancelled") {
      working.delete(terminal.address);
      if (terminal.state === "live" && !reported.has(terminal.address)) {
        reported.add(terminal.address);
        log(`terminal ${terminal.name} runs for ${id}, which is not open; it is left alone`);
      }
      return;
    }
    await (kind === "check" ? check : worker)(terminal, item);
  }

  /** A run or a check that the ledger expects and hc does not have. */
  async function missing(item: WorkItem, terminals: HcTerminal[]) {
    const run = item.runs.at(-1);
    if (item.status === "running" && run?.terminal && !run.endedAt) {
      const exists = terminals.some(
        (t) => t.labels["sf.run"] === run.id && Number(t.labels["sf.launch"]) >= run.launch,
      );
      if (!exists) {
        await signalRun(item.id, run, run.launch, (await readResult(paths, run.id)) ? "reported" : "lost");
      }
    }
    // "queued" is the status of an item whose setup commands run.
    if (!["queued", "checking"].includes(item.status) || context.cleaning.has(item.id)) return;
    const lost = item.checks.filter(
      (record: CheckRecord) => record.status === "running" && !terminals.some((t) => t.labels["sf.check"] === record.id),
    );
    if (lost.length === 0) return;
    const definition = await readDefinition(paths, item.definition);
    for (const record of lost) {
      await effects.ensureCheck({ item, id: record.id, ...checkCommand(definition, record.check) });
    }
  }

  async function compareNow() {
    // Items first: a terminal the ledger names then exists by the time hc is asked.
    const items = await engine.items(undefined, { closed: true });
    const terminals = await hc.list({}, { all: true });
    const byId = new Map(items.map((item) => [item.id, item]));
    // One broken item or terminal must not keep the others from being compared.
    const attempt = (work: Promise<unknown>) =>
      work.catch((error) => log(error instanceof Error ? error.message : String(error)));
    for (const terminal of terminals) await attempt(evaluate(terminal, byId));
    for (const item of items) {
      if (item.status !== "done" && item.status !== "cancelled") await attempt(missing(item, terminals));
    }
    await attempt(onCompare());
  }

  const events = hc.events({}, abort.signal)[Symbol.asyncIterator]();

  async function watch() {
    for (let next = await events.next(); !next.done; next = await events.next()) {
      const event: HcEvent = next.value;
      if (event.type === "changed") void enqueue(() => evaluate(event.terminal));
      // A snapshot follows a gap, in which anything may have happened.
      else if (event.type === "snapshot") void enqueue(compareNow);
    }
  }

  await events.next(); // the first snapshot: from here on, no change is lost
  // Not through the queue: if the comparison fails, nothing may resume.
  await compareNow().catch((error) => {
    abort.abort();
    throw error;
  });
  engine.resume();
  await enqueue(async () => {
    const calls = held!;
    held = undefined;
    for (const call of calls) await call().catch((error) => log(error instanceof Error ? error.message : String(error)));
  });
  const watching = watch().catch((error) => log(`hc events ended: ${error}`));
  const interval = setInterval(() => void enqueue(compareNow), timing.compareMs);

  return {
    working: () => [...new Set(working.values())],
    compare: () => enqueue(compareNow),
    async close() {
      abort.abort();
      clearInterval(interval);
      for (const timer of timers.values()) clearTimeout(timer);
      await watching;
      await queue;
    },
  };
}
