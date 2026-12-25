import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, STATUS_CODES, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import type { Direction, Engine, FactoryView, ItemResponse, Journal, Live, StateResponse, WorkItem } from "@sf/contracts";
import { WebSocketServer, type WebSocket } from "ws";
import { parseCommandRequest } from "./command.ts";

/** What the server shows that neither the engine nor the journal knows. */
export interface Views {
  factories(): Promise<FactoryView[]>;
  direction(item: WorkItem): Promise<Direction | undefined>;
  diff(item: WorkItem): Promise<string>;
  /** "factory" and "direction" messages. The engine sends the others. */
  subscribe(listener: (message: Live) => void): () => void;
}

export interface ServerOptions {
  engine: Pick<Engine, "execute" | "items" | "item" | "entries" | "subscribe">;
  journal: Pick<Journal, "read">;
  views: Views;
  webDir: string;
  token: string;
  port: number; // 0 picks a free port
}

export interface Server {
  port: number;
  /** A code for one `GET /login?code=`. */
  createLoginCode(): string;
  close(): Promise<void>;
}

const CLOSED_ITEM_DAYS = 7;
const ENTRY_LIMIT = 200;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function send(response: ServerResponse, status: number, type: string, body: string | Buffer) {
  response.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(body);
}

const sendJson = (response: ServerResponse, value: unknown, status = 200) => send(response, status, "application/json", JSON.stringify(value));
const sendText = (response: ServerResponse, body: string, status = 200) => send(response, status, "text/plain; charset=utf-8", body);
const sendStatus = (response: ServerResponse, status: number) => sendText(response, `${STATUS_CODES[status]}\n`, status);

const digest = (text: string) => createHash("sha256").update(text).digest();

/** A whole number from the query, `fallback` when absent, undefined when it is not one. */
function queryNumber(url: URL, name: string, fallback: number): number | undefined {
  const text = url.searchParams.get(name);
  if (text === null) return fallback;
  return /^\d+$/.test(text) ? Number(text) : undefined;
}

async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size <= MAX_BODY_BYTES ? Buffer.concat(chunks).toString("utf8") : undefined;
}

export async function startServer({ engine, journal, views, webDir, token, port }: ServerOptions): Promise<Server> {
  const loginCodes = new Set<string>();
  const tokenDigest = digest(token);
  const webRoot = resolve(webDir);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  let host = "";

  const isOwnAddress = (request: IncomingMessage) =>
    request.headers.host === host && (request.headers.origin === undefined || request.headers.origin === `http://${host}`);

  function hasToken(request: IncomingMessage): boolean {
    const bearer = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const cookie = request.headers.cookie?.match(/(?:^|;\s*)sf_token=([^;]*)/)?.[1];
    return [bearer, cookie].some((given) => given !== undefined && timingSafeEqual(digest(given), tokenDigest));
  }

  async function state(): Promise<StateResponse> {
    const [factories, items] = await Promise.all([views.factories(), engine.items(undefined, { closed: true })]);
    const since = Date.now() - CLOSED_ITEM_DAYS * 24 * 60 * 60 * 1000;
    return {
      factories,
      items: items.filter((item) => (item.status !== "done" && item.status !== "cancelled") || Date.parse(item.updatedAt) >= since),
    };
  }

  async function itemResponse(item: WorkItem): Promise<ItemResponse> {
    const [entries, direction] = await Promise.all([engine.entries({ item: item.id }, ENTRY_LIMIT), views.direction(item)]);
    const run = item.runs.at(-1);
    const attach = run?.terminal && !run.endedAt ? `hc attach ${run.terminal.address}` : undefined;
    return { item, entries, direction, attach };
  }

  async function handleItem(response: ServerResponse, url: URL, id: string, rest: string[]) {
    const item = await engine.item(id);
    if (!item) return sendStatus(response, 404);
    const [view, round, check] = rest;
    if (rest.length === 0) return sendJson(response, await itemResponse(item));
    if (rest.length === 1 && view === "events") {
      const after = queryNumber(url, "after", 0);
      return after === undefined ? sendStatus(response, 400) : sendJson(response, await journal.read(item.id, after));
    }
    if (rest.length === 1 && view === "diff") return sendText(response, await views.diff(item));
    if (rest.length === 3 && view === "checks") {
      const record = item.checks.find((candidate) => candidate.id === `${item.id}/checks/${round}/${check}`);
      const log = record && (await readFile(record.logPath).catch(ignoreMissing));
      return log === undefined ? sendStatus(response, 404) : send(response, 200, "text/plain; charset=utf-8", log);
    }
    return sendStatus(response, 404);
  }

  async function handleApi(request: IncomingMessage, response: ServerResponse, url: URL, path: string[]) {
    const [, resource, id, ...rest] = path;
    if (request.method === "POST" && path.length === 2 && resource === "commands") {
      const body = await readBody(request);
      if (body === undefined) return sendStatus(response, 413);
      const parsed = parseCommandRequest(body);
      if (!parsed) return sendJson(response, { ok: false, error: "invalid", message: "Not a command request." });
      return sendJson(response, await engine.execute(parsed.id, parsed.command, "owner"));
    }
    if (request.method === "POST" && path.length === 2 && resource === "login-codes") {
      return sendJson(response, { code: createLoginCode() });
    }
    if (request.method !== "GET") return sendStatus(response, 404);
    if (path.length === 2 && resource === "state") return sendJson(response, await state());
    if (resource === "items" && id !== undefined) return handleItem(response, url, id, rest);
    if (resource === "factories" && rest.length === 1 && rest[0] === "entries") {
      const limit = queryNumber(url, "limit", ENTRY_LIMIT);
      if (limit === undefined) return sendStatus(response, 400);
      if (!(await views.factories()).some((factory) => factory.id === id)) return sendStatus(response, 404);
      return sendJson(response, { entries: await engine.entries({ factory: id! }, limit) });
    }
    return sendStatus(response, 404);
  }

  function handleLogin(response: ServerResponse, url: URL) {
    if (!loginCodes.delete(url.searchParams.get("code") ?? "")) return sendStatus(response, 401);
    response.writeHead(302, { location: "/", "set-cookie": `sf_token=${token}; Path=/; HttpOnly; SameSite=Strict`, "cache-control": "no-store" });
    response.end();
  }

  async function handleStatic(response: ServerResponse, pathname: string) {
    const file = resolve(webRoot, `.${pathname === "/" ? "/index.html" : pathname}`);
    if (!file.startsWith(webRoot + sep)) return sendStatus(response, 404);
    const body = await readFile(file).catch(ignoreMissing);
    if (body === undefined) return sendStatus(response, 404);
    send(response, 200, CONTENT_TYPES[extname(file)] ?? "application/octet-stream", body);
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (!isOwnAddress(request)) return sendStatus(response, 403);
    const url = new URL(request.url!, `http://${host}`);
    let path: string[];
    let pathname: string;
    try {
      path = url.pathname.slice(1).split("/").map(decodeURIComponent);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendStatus(response, 400);
    }
    if (path[0] === "api") return hasToken(request) ? handleApi(request, response, url, path) : sendStatus(response, 401);
    if (request.method !== "GET") return sendStatus(response, 404);
    return url.pathname === "/login" ? handleLogin(response, url) : handleStatic(response, pathname);
  }

  function createLoginCode(): string {
    const code = randomBytes(32).toString("base64url");
    loginCodes.add(code);
    return code;
  }

  /** Sends "hello" first, then what changed since the connection opened. */
  async function goLive(socket: WebSocket) {
    let early: Live[] | undefined = [];
    const transmit = (message: Live) => {
      if (socket.readyState !== socket.OPEN) return;
      if (socket.bufferedAmount > MAX_BUFFERED_BYTES) return socket.terminate();
      socket.send(JSON.stringify(message));
    };
    const listener = (message: Live) => (early ? early.push(message) : transmit(message));
    const unsubscribers = [engine.subscribe(listener), views.subscribe(listener)];
    socket.on("close", () => unsubscribers.forEach((unsubscribe) => unsubscribe()));
    socket.on("error", () => socket.terminate());
    try {
      transmit({ type: "hello", state: await state() });
      early.forEach(transmit);
      early = undefined;
    } catch (error) {
      console.error(error);
      socket.close(1011);
    }
  }

  function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on("error", () => socket.destroy());
    const status = !isOwnAddress(request) ? 403 : !hasToken(request) ? 401 : request.url !== "/api/live" ? 404 : undefined;
    if (status) return socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    sockets.handleUpgrade(request, socket, head, goLive);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      console.error(error);
      if (response.headersSent) response.destroy();
      else sendStatus(response, 500);
    });
  });
  server.on("upgrade", upgrade);
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", done);
  });
  const boundPort = (server.address() as AddressInfo).port;
  host = `127.0.0.1:${boundPort}`;

  return {
    port: boundPort,
    createLoginCode,
    async close() {
      sockets.clients.forEach((socket) => socket.terminate());
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closed;
    },
  };
}

function ignoreMissing(error: NodeJS.ErrnoException): undefined {
  if (error.code === "ENOENT" || error.code === "EISDIR" || error.code === "ENOTDIR") return undefined;
  throw error;
}
