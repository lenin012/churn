export type AgentState = "idle" | "working" | "done" | "blocked" | "error";

/** The fields we use of hc's Terminal object. Names match hc's JSON. */
export interface HcTerminal {
  address: string;
  name: string | null;
  labels: Record<string, string>;
  cwd: string;
  state: "live" | "finished";
  status: { state: AgentState; kind?: string | null; msg?: string } | null;
  turn: number; // goes up when a turn is done, and also when the program blocks
  exit_code: number | null;
  keep: boolean;
  signal: number | null;
  reason: string | null;
  created_ms: number;
  finished_ms: number | null;
}

export interface HcRunRequest {
  name: string; // 1-32 of a-z 0-9 - _
  cwd: string;
  labels: Record<string, string>;
  command: { argv: string[] } | { line: string };
  env: Record<string, string>; // never secret values
  keep?: true; // only the project driver opts in (ADR 0047); omitted, hc's default of false holds
}

export type HcEvent =
  | { type: "snapshot"; terminals: HcTerminal[] } // first, and after every gap
  | { type: "changed"; terminal: HcTerminal; change: string } // created, status, turn, labels, keep, or finished; `terminal` is complete. Status "done" comes before its "turn"
  | { type: "removed"; address: string };

export class HcError extends Error {
  readonly kind: string; // hc's data.kind, e.g. "name_taken", "not_found", "blocked"; "disconnected" when hc connect ended during the call
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** `terminal` is always an address. A name can point at someone else's terminal. */
export interface HcDriver {
  /** Always no_parent and no_notify. keep is sent only when the request asks for it. */
  // After a "disconnected" error hc may still have started it: list by label before trying again.
  // argv[0] must be an absolute path, because hc takes a bare name as a template if one exists.
  run(request: HcRunRequest): Promise<HcTerminal>;
  list(labels: Record<string, string>, options?: { all?: boolean }): Promise<HcTerminal[]>;
  get(terminal: string): Promise<HcTerminal | undefined>;
  read(terminal: string, lines: number): Promise<string>;
  /** Sets these labels and leaves the others. */
  label(terminal: string, labels: Record<string, string>): Promise<void>;
  /** Types only if the status is "working"; otherwise rejects with "status_mismatch", "blocked", or "finished". */
  sendWhileWorking(terminal: string, text: string): Promise<{ turn: number }>;
  keys(terminal: string, keys: string[]): Promise<void>;
  interrupt(terminal: string): Promise<{ outcome: string }>;
  /** Resolves when the terminal is finished. Success if it already was. */
  kill(terminal: string): Promise<void>;
  rm(terminal: string): Promise<void>;
  /** Reconnects by itself; ends only when `signal` aborts. */
  events(labels: Record<string, string>, signal: AbortSignal): AsyncIterable<HcEvent>;
  close(): Promise<void>;
}
