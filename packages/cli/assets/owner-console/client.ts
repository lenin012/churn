// How the owner console reads the floor and writes to the curator (ADR 0075): the bound `churn` with an argument array,
// never a shell. What is not known to have happened or not stays `unknown`, and keeps its key for a retry.
import { createHash, randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Binding, fingerprint } from "./binding.ts";
import { type Intent, type Operation, operations } from "./operations.ts";

/** pi's `exec`, as far as it is used here. */
export interface Exec {
  exec(
    command: string,
    args: string[],
    options: { cwd: string; timeout: number; signal?: AbortSignal },
  ): Promise<{ stdout: string; stderr: string; code: number; killed: boolean }>;
}

/** What `churn driver-floor --details` prints. */
export interface Floor {
  repo: string;
  readAt: string;
  requests: {
    request: string;
    state: "running" | "asked" | "drafted" | "failed";
    /** Still recorded as running, but its curator's run was killed. */
    runnerGone?: boolean;
    origin: "owner" | "external";
    reason: string | null;
    text: string;
    createdAt: string;
    updatedAt: string;
    questions?: { field: string; question: string; options: string[]; default: string; blocks: boolean }[];
    draft?: { kind: "order" | "feature"; at: string; [field: string]: unknown };
    revision: string | null;
  }[];
  orders: { order: string; title: string; status: string; cause: string | null; [field: string]: unknown }[];
  homePatches: { order: string; title: string; updatedAt: string; command: string; needs: string }[];
  outbox: {
    store: string | null;
    cursor: number;
    events: { seq: number; name: string; at: string; data: { id: string; state: string; orderId?: string } }[];
    more: boolean;
    reset: boolean;
  };
}

/** What a write printed. */
export interface Written {
  request: string;
  orders?: { order: string; slug: string }[];
}

export type Outcome =
  | { kind: "applied"; result: Written }
  | { kind: "refused"; reason: string }
  | { kind: "unknown"; reason: string };

const TIMEOUT_MS = 120_000;

/** The result line, which the CLI prints right after its commit. */
function written(stdout: string, request: string | null): Written | undefined {
  for (const line of stdout.split("\n")) {
    try {
      const value = JSON.parse(line);
      if (typeof value?.request === "string" && (request === null || value.request === request)) return value;
    } catch {
      // Not the result, or one that was cut off.
    }
  }
  return undefined;
}

export function consoleClient(pi: Exec, binding: Binding) {
  const folder = dirname(binding.sessions);
  const records = operations(join(folder, "operations"));
  let writing = false;

  const churn = (args: string[], signal?: AbortSignal) =>
    pi.exec(binding.churn, args, { cwd: binding.repo, timeout: TIMEOUT_MS, signal });

  async function call(args: string[], request: string | null): Promise<Outcome> {
    try {
      const { stdout, stderr, code, killed } = await churn(args);
      const result = written(stdout, request);
      if (result) return { kind: "applied", result };
      const reason = stderr.trim() || `churn ${killed ? "was stopped" : `exited with ${code}`} and printed no result`;
      // The CLI exits 1 without a result only for what it refused before the commit.
      return { kind: code === 1 && !killed ? "refused" : "unknown", reason };
    } catch (error) {
      return { kind: "unknown", reason: (error as Error).message };
    }
  }

  /** Nothing while another write is in flight. */
  async function write(
    intent: Omit<Intent, "textHash">,
    text: string | null,
    retries: (operation: Operation) => boolean,
  ): Promise<Outcome | undefined> {
    if (writing) return undefined;
    writing = true;
    let textFile: string | undefined;
    try {
      if (fingerprint(binding) !== binding.fingerprint) {
        return { kind: "refused", reason: "Churn changed since this console started: quit and run `churn console` again" };
      }
      if (!binding.side) {
        return { kind: "refused", reason: "no side is declared, so this console only reads" };
      }
      if (text !== null) {
        textFile = join(folder, `text-${randomUUID()}`);
        writeFileSync(textFile, text, { mode: 0o600, flag: "wx" });
      }
      const textHash = text === null ? null : createHash("sha256").update(text).digest("hex");
      const { operation, retried } = records.begin({ ...intent, textHash }, retries);
      const { command, request, revision, origin } = operation;
      const outcome = await call([
        ...command.split(" "),
        ...(request === null ? [] : [request]),
        ...(textFile === undefined ? [] : ["--text-file", textFile]),
        "--repo", binding.repo,
        ...(revision === null ? [] : ["--if-current", revision]),
        "--key", operation.key,
        ...(command === "curate new" && origin === "external" ? ["--external"] : []),
      ], request);
      // A refused retry says nothing of the call before it, which may have committed.
      if (outcome.kind === "refused" && retried) return { kind: "unknown", reason: outcome.reason };
      if (outcome.kind !== "unknown") records.end(operation.key);
      return outcome;
    } finally {
      if (textFile !== undefined) rmSync(textFile, { force: true });
      writing = false;
    }
  }

  return {
    /** A failed read throws, so that it never looks like an empty floor. */
    async readFloor(after?: number, signal?: AbortSignal): Promise<Floor> {
      const { stdout, stderr, code, killed } = await churn([
        "driver-floor", "--repo", binding.repo, "--json", "--details",
        ...(after === undefined ? [] : ["--after", String(after)]),
      ], signal);
      if (code !== 0 || killed) {
        throw new Error(stderr.trim().split("\n")[0] || `churn exited with ${code}`);
      }
      const floor = JSON.parse(stdout) as Floor;
      if (floor.repo !== binding.repo) throw new Error(`the answer is of another repository, ${floor.repo}`);
      return floor;
    },

    /** Always a new request, unless `retry` is the key of a pending one with the same text and origin. */
    submit: (text: string, { external = false, retry }: { external?: boolean; retry?: string } = {}) =>
      write(
        { command: "curate new", request: null, revision: null, origin: external ? "external" : "owner" },
        text,
        (operation) => operation.key === retry,
      ),

    answer: (request: string, revision: string, text: string) =>
      write({ command: "curate answer", request, revision, origin: "owner" }, text, () => true),

    handIn: (request: string, revision: string) =>
      write({ command: "curate hand-in", request, revision, origin: "owner" }, null, () => true),

    /** The writes whose outcome is not known. */
    pending: records.pending,
    /** For the owner to drop one, after seeing on the floor what became of it. */
    forget: records.end,
  };
}
