import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export type Labels = Record<string, string>;

export type Terminal = {
  address: string;
  name: string | null;
  argv: string[];
  cwd: string;
  labels: Labels;
  state: 'live' | 'finished' | (string & {});
  reason: string | null;
  exit_code: number | null;
  signal: number | null;
  parent: string | null;
  die_with_parent: boolean;
  pid: number | null;
  created_ms: number;
  finished_ms: number | null;
};

export type HcEvent = { seq: number; terminal?: string } & (
  | { type: 'created'; data: Terminal }
  | { type: 'finished'; data: Pick<Terminal, 'exit_code' | 'signal' | 'reason' | 'finished_ms'> }
  | { type: 'foreground'; data: { pid: number; name: string; argv: string[]; cwd: string } }
  | { type: 'labels' | 'title' | 'keep' | 'removed' | 'doc'; data: unknown }
);

export type Snapshot = { type: 'snapshot'; seq: number; terminals: Terminal[] };

export class HcError extends Error {
  kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

type Reply = { id?: number; result?: any; error?: { message: string; data: { kind: string } }; method?: string; params?: any };

function openConnection() {
  const child = spawn('hc', ['connect'], { stdio: ['pipe', 'pipe', 'inherit'] });
  // A spawn failure or a dead child also ends stdout, which is where callers learn of it.
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  const lines = createInterface({ input: child.stdout });
  const write = (id: number, method: string, params: object) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return { child, lines, write };
}

export function openRpc() {
  const { child, lines, write } = openConnection();
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  let lastId = 0;
  let closed = false;

  lines.on('line', (line) => {
    const reply: Reply = JSON.parse(line);
    const request = pending.get(reply.id!);
    if (!request) return;
    pending.delete(reply.id!);
    if (reply.error) request.reject(new HcError(reply.error.data.kind, reply.error.message));
    else request.resolve(reply.result);
  });
  lines.on('close', () => {
    closed = true;
    for (const request of pending.values()) request.reject(new HcError('disconnected', 'hc connect ended'));
    pending.clear();
  });

  return {
    pid: child.pid!,
    request<T = any>(method: string, params: object = {}): Promise<T> {
      if (closed) return Promise.reject(new HcError('disconnected', 'hc connect ended'));
      return new Promise((resolve, reject) => {
        pending.set(++lastId, { resolve, reject });
        write(lastId, method, params);
      });
    },
    close: () => child.stdin.end(),
  };
}

// A subscribed connection answers no further requests, so each subscription gets its own.
// Ends when `signal` aborts. Throws when events may have been lost: subscribe again.
export async function* events(labels: Labels, signal: AbortSignal): AsyncGenerator<Snapshot | HcEvent> {
  const { child, lines, write } = openConnection();
  const stop = () => child.kill();
  signal.addEventListener('abort', stop);
  try {
    if (signal.aborted) return;
    write(1, 'events.subscribe', { labels });
    for await (const line of lines) {
      const message: Reply = JSON.parse(line);
      if (message.error) throw new HcError(message.error.data.kind, message.error.message);
      if (message.result) yield { type: 'snapshot', ...message.result };
      else if (message.method === 'event') yield message.params;
      else if (message.method !== 'heartbeat') throw new HcError('missed', `hc sent ${message.method}`);
    }
    if (!signal.aborted) throw new HcError('disconnected', 'hc connect ended');
  } finally {
    signal.removeEventListener('abort', stop);
    child.kill();
  }
}

export function connect() {
  const rpc = openRpc();
  return {
    // With no `caller` the terminal has no parent, so it outlives whoever started it.
    run: (options: { argv: string[]; name: string; cwd: string; labels: Labels; env?: Labels }) =>
      rpc.request<Terminal>('terminal.run', { ...options, no_parent: true, no_notify: true }),
    list: async (labels: Labels) =>
      (await rpc.request<{ terminals: Terminal[] }>('terminal.list', { labels, all: true })).terminals,
    get: (terminal: string) => rpc.request<Terminal>('terminal.get', { terminal }),
    read: async (terminal: string, lines = 0) =>
      (await rpc.request<{ text: string }>('terminal.read', { terminal, lines })).text,
    send: (terminal: string, text: string) => rpc.request<{ turn: number }>('terminal.send', { terminal, text }),
    kill: (terminal: string) => rpc.request<Terminal>('terminal.kill', { terminal }),
    remove: (terminal: string) => rpc.request<{ removed: string }>('terminal.rm', { terminal }),
    close: rpc.close,
  };
}
