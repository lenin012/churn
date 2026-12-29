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
    questions?: { field: string; question: string; options: string[]; default?: string; blocks: boolean }[];
    draft?: { kind: "order" | "feature"; at: string; [field: string]: unknown };
    revision: string | null;
  }[];
  orders: { order: string; title: string; status: string; cause: string | null; [field: string]: unknown }[];
  homePatches: { order: string; title: string; updatedAt: string; command: string; needs: string }[];
  delegation?: { grants: GrantReport[] };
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

export interface Limits {
  retries: number;
  concurrent: number;
  /** null is no ceiling. */
  ceilingMicros: number | null;
}

/** One grant of `delegation`, as far as it is used here. */
export interface GrantReport {
  grantId: string;
  level: "outcome" | "project" | "session";
  version: number;
  state: "active" | "paused" | "revoked" | "expired";
  outcome: string | null;
  criteria: { id: string; text: string; check: string; evidence: "automated" | "visual" }[];
  scope: { paths: string[]; leave: string[] };
  actions: string[];
  choices: string[];
  limits: Limits;
  expiresAt: string;
  ceiling: { ceiling: number; spent: number; held: number; available: number } | null;
  inFlight: { subject: string; kind: string; state: string | null }[];
  retries: { subject: string; used: number; left: number }[];
  operations: { actor: string; action: string; target: string; outcome: string; at: string; [field: string]: unknown }[];
  packets: { id: string; subject: string; stateKey: string; body: { choices: { id: string; consequence: string }[] } }[];
  milestones: { subject: string; name: string; at: string }[];
  result: string | null;
}

export type GrantOp =
  | {
    op: "issue";
    input: {
      level: "outcome";
      outcome: string;
      criteria: GrantReport["criteria"];
      scope: GrantReport["scope"];
      actions: string[];
      choices: string[];
      limits: Limits;
      expiresAt: string;
    };
  }
  | { op: "pause" | "resume" | "revoke"; grantId: string; version: number }
  | { op: "adjust"; grantId: string; version: number; limits?: Limits; expiresAt?: string }
  | { op: "confirm"; action: string; target: string; revision: string | null; input: unknown }
  | { op: "resolve"; packetId: string; stateKey: string; choice: string };

/** What `churn delegate-run` takes: under one grant or one confirmation. */
export type DelegatedOp = { session: string; model: string | null; grantId?: string; confirmationId?: string } & (
  | { op: "submit"; requestId: string; text: string }
  | { op: "answer"; requestId: string; revision: string; choices: number[]; justification: string }
  | { op: "revise"; requestId: string; revision: string; text?: string }
  | { op: "hand_in"; requestId: string; revision: string }
);

/** What `churn delegate-run` printed. */
export interface Delegated {
  done: "delegate";
  request: string;
  orders?: { order: string; slug: string }[];
}

/** What `churn grant-run` printed. */
export interface Granted {
  done: GrantOp["op"];
  grantId?: string;
  state?: string;
  version?: number;
  confirmationId?: string;
  result?: "resolved" | "stale";
}

export type Outcome<T = Written> =
  | { kind: "applied"; result: T }
  | { kind: "refused"; reason: string }
  | { kind: "unknown"; reason: string };

const TIMEOUT_MS = 120_000;

/** The result line, which the CLI prints right after its commit. */
function resultLine<T>(stdout: string, is: (value: any) => boolean): T | undefined {
  for (const line of stdout.split("\n")) {
    try {
      const value = JSON.parse(line);
      if (is(value)) return value;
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

  async function call<T>(args: string[], is: (value: any) => boolean): Promise<Outcome<T>> {
    try {
      const { stdout, stderr, code, killed } = await churn(args);
      const result = resultLine<T>(stdout, is);
      if (result) return { kind: "applied", result };
      const reason = stderr.trim() || `churn ${killed ? "was stopped" : `exited with ${code}`} and printed no result`;
      // The CLI exits 1 without a result only for what it refused before the commit.
      return { kind: code === 1 && !killed ? "refused" : "unknown", reason };
    } catch (error) {
      return { kind: "unknown", reason: (error as Error).message };
    }
  }

  /** Nothing while another write is in flight. */
  async function write<T = Written>(
    intent: Omit<Intent, "textHash">,
    text: string | null,
    retries: (operation: Operation) => boolean,
    /** What the result line of an internal command says is done. */
    done?: string,
  ): Promise<Outcome<T> | undefined> {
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
      const internal = command.endsWith("-run");
      const outcome = await call<T>([
        ...command.split(" "),
        // The text of an internal command names what it changes.
        ...(internal || request === null ? [] : [request]),
        ...(textFile === undefined ? [] : ["--text-file", textFile]),
        "--repo", binding.repo,
        ...(internal || revision === null ? [] : ["--if-current", revision]),
        "--key", operation.key,
        ...(command === "curate new" && origin === "external" ? ["--external"] : []),
      ], internal
        ? (value) => value?.done === done
        : (value) => typeof value?.request === "string" && (request === null || value.request === request));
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

    /** For the `/churn` handlers only. The same operation again retries a pending one with its key. */
    grant: (operation: GrantOp) =>
      write<Granted>(
        {
          command: "grant-run",
          request: "grantId" in operation ? operation.grantId
            : operation.op === "resolve" ? operation.packetId
            : operation.op === "confirm" ? operation.target : null,
          revision: "version" in operation ? String(operation.version)
            : operation.op === "resolve" ? operation.stateKey
            : operation.op === "confirm" ? operation.revision : null,
          origin: "owner",
        },
        JSON.stringify(operation),
        () => true,
        operation.op,
      ),

    /** One operation of the assistant. Never retried: one with an unknown outcome is the owner's to look at. */
    delegate: (operation: DelegatedOp) =>
      write<Delegated>(
        {
          command: "delegate-run",
          request: operation.requestId,
          revision: "revision" in operation ? operation.revision : null,
          origin: "external",
        },
        JSON.stringify(operation),
        () => false,
        "delegate",
      ),

    /** The writes whose outcome is not known. */
    pending: records.pending,
    /** For the owner to drop one, after seeing on the floor what became of it. */
    forget: records.end,
  };
}
