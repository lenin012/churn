import type { Command, CommandRequest, CommandResult, Live } from "@sf/contracts";

export type Connection = "connecting" | "open" | "lost" | "signed_out";

export async function getJson<T>(path: string): Promise<T> {
  return (await get(path)).json() as Promise<T>;
}

export async function getText(path: string): Promise<string> {
  return (await get(path)).text();
}

async function get(path: string): Promise<Response> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response;
}

export function itemPath(item: string): string {
  return `/api/items/${encodeURIComponent(item)}`;
}

/**
 * A command keeps its id until the daemon answers it. Sending it again after a lost
 * response therefore runs it once.
 */
export function commandSender(post: typeof fetch): (command: Command) => Promise<CommandResult> {
  const unanswered = new Map<string, string>();
  return async (command) => {
    const content = JSON.stringify(command);
    const id = unanswered.get(content) ?? crypto.randomUUID();
    unanswered.set(content, id);
    const response = await post("/api/commands", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, command } satisfies CommandRequest),
    });
    if (!response.ok) throw new Error(`The daemon refused the request: ${response.status}`);
    const result = (await response.json()) as CommandResult;
    unanswered.delete(content);
    return result;
  };
}

export type LiveSocket = Pick<WebSocket, "onopen" | "onmessage" | "onclose" | "close">;

/** Connects again after every loss; the daemon starts each connection with `hello`. */
export function connectLive(options: {
  open: () => LiveSocket;
  receive: (message: Live) => void;
  status: (connection: Connection) => void;
  signedOut: () => Promise<boolean>;
  delayMs?: number;
}): () => void {
  let socket: LiveSocket;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const connect = () => {
    socket = options.open();
    socket.onopen = () => options.status("open");
    socket.onmessage = (message) => options.receive(JSON.parse(String(message.data)) as Live);
    socket.onclose = async () => {
      if (stopped) return;
      options.status("lost");
      // A WebSocket does not say why it was refused, so ask over HTTP.
      if (await options.signedOut()) options.status("signed_out");
      if (!stopped) timer = setTimeout(connect, options.delayMs ?? 1000);
    };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    socket.close();
  };
}
