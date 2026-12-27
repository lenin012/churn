// The HTTP side of `churn dashboard`: GET only, on loopback only, and a fixed set of routes.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findProjects, ownRepo, readFloor, repoFile } from "./dashboard-data.ts";
import { linked, readTerminals } from "./dashboard-terminals.ts";

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  // The roadmap and onboarding pages have inline scripts.
  "Content-Security-Policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const HTML = "text/html; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";
const TEXT = "text/plain; charset=utf-8";

/** The routes that serve a file of the assets folder as it is. */
const ASSETS: Record<string, [name: string, type: string]> = {
  "/": ["index.html", HTML],
  "/assets/dashboard.css": ["dashboard.css", "text/css; charset=utf-8"],
  "/assets/dashboard.js": ["dashboard.js", "text/javascript; charset=utf-8"],
};

interface Content {
  type: string;
  body: string | Buffer;
}

async function repoOf(key: string): Promise<string | undefined> {
  if (key === "churn") return ownRepo;
  return (await findProjects()).projects.find((project) => project.key === key)?.repo;
}

/** `path` is as it was sent, so that nothing has resolved its `..` before the route is matched. */
async function contentOf(path: string, assets: string): Promise<Content | undefined> {
  const asset = Object.hasOwn(ASSETS, path) ? ASSETS[path] : undefined;
  if (asset) return { type: asset[1], body: readFileSync(join(assets, asset[0])) };
  if (path === "/snapshot.json") {
    // The terminals first: reading the floor can block, and their commands must have started by then.
    const [terminals, floor] = await Promise.all([readTerminals(), readFloor()]);
    return { type: JSON_TYPE, body: JSON.stringify({ ...floor, terminals: linked(terminals, floor.line) }) };
  }
  if (path === "/onboarding/") {
    // The guide is this repository's, whatever roadmaps the nav lists.
    const page = readFileSync(join(assets, "onboarding.html"), "utf8");
    return { type: HTML, body: page.replace("%FILES%", "/projects/churn/files/").replace("%ROADMAP%", "/projects/churn/roadmap/") };
  }

  const [, key, rest] = /^\/projects\/([^/]+)\/(.*)$/.exec(path) ?? [];
  if (key === undefined || rest === undefined) return undefined;
  const file = rest.startsWith("files/") ? rest.slice("files/".length) : undefined;
  if (file === undefined && rest !== "roadmap/" && rest !== "roadmap/roadmap.json") return undefined;
  const repo = await repoOf(key);
  if (repo === undefined) return undefined;
  if (rest === "roadmap/") return { type: HTML, body: readFileSync(join(assets, "roadmap.html")) };
  if (file === undefined) {
    const body = repoFile(repo, "docs/roadmap/roadmap.json");
    return body && { type: JSON_TYPE, body };
  }
  let decoded;
  try {
    decoded = decodeURIComponent(file);
  } catch {
    return undefined;
  }
  // As plain text whatever it is, so that no file of a repository runs in the page.
  const body = repoFile(repo, decoded);
  return body && { type: TEXT, body };
}

function send(response: ServerResponse, status: number, { type, body }: Content, headers: Record<string, string> = {}) {
  response.writeHead(status, { ...HEADERS, ...headers, "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
  response.end(body);
}

const refuse = (response: ServerResponse, status: number, body: string, headers?: Record<string, string>) =>
  send(response, status, { type: TEXT, body: `${body}\n` }, headers);

async function answer(request: IncomingMessage, response: ServerResponse, port: number, assets: string) {
  // Another name for this address could be one that a web page controls.
  if (request.headers.host !== `127.0.0.1:${port}`) return refuse(response, 403, "Forbidden");
  if (request.method !== "GET") return refuse(response, 405, "Method not allowed", { Allow: "GET" });
  const content = await contentOf(request.url!.split("?")[0]!, assets);
  if (!content) return refuse(response, 404, "Not found");
  send(response, 200, content);
}

/** The listening server. It rejects when it cannot listen, such as on a port in use. */
export function serveDashboard(
  port: number,
  assets = fileURLToPath(new URL("../assets/dashboard", import.meta.url)),
): Promise<Server> {
  // Without `requireHostHeader`, Node would answer a request with no Host itself, without these headers.
  const server = createServer({ requireHostHeader: false }, (request, response) => {
    answer(request, response, (server.address() as AddressInfo).port, assets).catch(() => {
      refuse(response, 500, "Internal error");
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}
