// The live hc terminals of `churn dashboard`, from read-only `hc` commands under one deadline.
// `hc connect` is not used: its list discards the machines, and closing it does not end a call that hangs.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { anchorOf, type LineRow } from "./dashboard-line.ts";

const BUDGET_MS = 500;
const DETAIL_LOOPS = 4;
const LATE = "hc did not answer in time";

export interface Terminal {
  address: string;
  name: string | null;
  where: string | null;
  program: string | null;
  cwd: string | null;
  status: { state: string; kind: string | null } | null;
  since: string | null;
  /** Whether its details were read. */
  traced: boolean;
  order: string | null;
  role: string | null;
  parent: string | null;
  /** Only to find the row. It is not served. */
  repo: string | null;
}

export interface Machine {
  name: string;
  local: boolean;
  state: string;
  /** Null when not known, and then `why` says why. */
  live: number | null;
  finished: number | null;
  why: string | null;
  terminals: Terminal[];
}

export interface Inventory {
  machines: Machine[];
  problems: string[];
}

/** What is read of hc's JSON. Nothing else of it is kept. */
type Json = Record<string, any>;

const text = (value: unknown) => (typeof value === "string" && value ? value : null);
/** The machine of an address, or null for this one. */
const machineOf = (address: string) => (address.includes("/") ? address.slice(0, address.lastIndexOf("/")) : null);
const reasonOf = (result: PromiseRejectedResult) => (result.reason as Error).message;

/** The JSON of one `hc` command. It settles only after the child has ended, and rejects with a fixed message. */
function hc(args: string[], signal: AbortSignal): Promise<Json> {
  return new Promise((resolve, reject) => {
    const options = { maxBuffer: 16 * 1024 * 1024, killSignal: "SIGKILL" as const };
    const child = execFile("hc", args, options, (error, stdout) => {
      signal.removeEventListener("abort", abort);
      if (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        return reject(new Error(signal.aborted ? LATE : missing ? "hc is not on the PATH" : "hc failed"));
      }
      try {
        resolve(Object(JSON.parse(stdout)));
      } catch {
        reject(new Error("hc failed"));
      }
    });
    // Only the child: hc may have started its server, which must go on. Its pipes may be held by that server.
    const abort = () => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    signal.addEventListener("abort", abort);
    child.stdin?.end();
  });
}

const listOf = async (args: string[], field: string, signal: AbortSignal) => {
  const list = (await hc(args, signal))[field];
  if (!Array.isArray(list)) throw new Error("hc failed");
  return list.map((entry): Json => Object(entry));
};

function terminalOf(listed: Json, detail: Json | undefined): Terminal {
  const address = listed.address as string;
  const labels: Json = Object(detail?.labels);
  const status: Json = Object(detail?.status ?? listed.status);
  const state = text(status.state);
  const created = detail?.created_ms ?? listed.created_ms;
  const since = typeof created === "number" && created >= 0 ? new Date(created) : null;
  let cwd = text(listed.cwd) ?? text(detail?.cwd);
  // Another machine's paths may look like this one's home and not be it.
  if (cwd && machineOf(address) === null && (cwd === homedir() || cwd.startsWith(`${homedir()}/`))) {
    cwd = `~${cwd.slice(homedir().length)}`;
  }
  return {
    address,
    name: text(listed.name),
    where: text(listed.where),
    program: text(listed.agent) ?? text(detail?.foreground?.name),
    cwd,
    status: state === null ? null : { state, kind: text(status.kind) },
    since: since && !Number.isNaN(since.getTime()) ? since.toISOString() : null,
    traced: detail !== undefined,
    order: text(labels["churn.order"]),
    role: text(labels["churn.role"]),
    parent: text(detail?.parent),
    repo: text(labels["churn.repo"]),
  };
}

/** It never rejects. */
export async function readTerminals(): Promise<Inventory> {
  const controller = new AbortController();
  const { signal } = controller;
  const deadline = performance.now() + BUDGET_MS;
  // The reading of the floor can block for longer than this. `setImmediate` lets what has arrived by then through.
  const timer = setTimeout(() => setImmediate(() => controller.abort()), BUDGET_MS);

  let listedMachines: unknown;
  const [listing, discovery] = await Promise.allSettled([
    hc(["ls", "--all", "--json"], signal).then((answer) => {
      if (!Array.isArray(answer.terminals)) throw new Error("hc failed");
      listedMachines = answer.machines;
      return answer.terminals.map((entry): Json => Object(entry)).filter((entry) => text(entry.address));
    }),
    listOf(["machine", "ls", "--json"], "machines", signal),
  ]);
  const listed = listing.status === "fulfilled" ? listing.value : [];
  const live = listed.filter((entry) => entry.state === "live");

  const details = new Map<Json, Json>();
  const queue = live.toSorted((a, b) => Number(machineOf(a.address) !== null) - Number(machineOf(b.address) !== null))
    .values();
  await Promise.all(Array.from({ length: DETAIL_LOOPS }, async () => {
    for (const entry of queue) {
      if (signal.aborted || performance.now() >= deadline) return;
      try {
        details.set(entry, await hc(["get", entry.address, "--json"], signal));
      } catch {
        // The row stays, without its details.
      }
    }
  }));
  clearTimeout(timer);

  const problems: string[] = [];
  const failure = listing.status === "rejected" ? reasonOf(listing) : null;
  if (failure) problems.push(failure);
  if (discovery.status === "rejected") problems.push(`Machines could not be discovered: ${reasonOf(discovery)}`);
  if (details.size < live.length) {
    problems.push(`The details of ${live.length - details.size} of ${live.length} terminals were not read.`);
  }

  // By name, with null for this machine.
  const states = new Map<string | null, string>([[null, failure ? "unknown" : "connected"]]);
  const found = discovery.status === "fulfilled"
    ? discovery.value
    : Array.isArray(listedMachines) ? listedMachines.map((entry): Json => Object(entry)) : [];
  for (const machine of found) {
    const name = text(machine.name);
    if (name) states.set(name, text(machine.state) ?? "unknown");
  }
  for (const { address } of listed) {
    if (!states.has(machineOf(address))) states.set(machineOf(address), "unknown");
  }

  const machines = [...states].map(([name, state]): Machine => {
    const here = (entry: Json) => machineOf(entry.address) === name;
    const why = failure ?? (state === "connected" || state === "unknown" ? null : `the machine is ${state}`);
    const count = (wanted: string) =>
      why ? null : listed.filter((entry) => here(entry) && entry.state === wanted).length;
    return {
      name: name ?? "This machine",
      local: name === null,
      state,
      live: count("live"),
      finished: count("finished"),
      why,
      terminals: live.filter(here).map((entry) => terminalOf(entry, details.get(entry))),
    };
  });
  return { machines, problems };
}

/** The inventory as it is served: each terminal with the anchor of its order's row, or null. */
export function linked({ machines, problems }: Inventory, line: LineRow[]) {
  return {
    machines: machines.map((machine) => ({
      ...machine,
      terminals: machine.terminals.map(({ repo, ...terminal }) => ({
        ...terminal,
        row: repo && terminal.order ? anchorOf(line, repo, terminal.order) : null,
      })),
    })),
    problems,
  };
}
