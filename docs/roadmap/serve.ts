// npm run roadmap, or node docs/roadmap/serve.ts [port]
// Serves docs/ and spikes/ on 127.0.0.1, so that the roadmap page can read its JSON and open the files it links to.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const port = Number(process.argv[2] ?? 4173);
const served = ["docs", "spikes"];
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

createServer((request, response) => {
  const end = (status: number, headers: Record<string, string> = {}) => response.writeHead(status, headers).end();
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  if (pathname === "/") return end(302, { location: "/docs/roadmap/" });

  let file: string;
  try {
    file = join(root, decodeURIComponent(pathname));
    // Tested after decoding: an encoded slash can hide a `..` from the URL parser.
    if (!served.some((folder) => file.startsWith(join(root, folder) + sep))) return end(404);
    if (statSync(file).isDirectory()) {
      // Without the slash, the page's relative links would point one folder up.
      if (!pathname.endsWith("/")) return end(302, { location: `${pathname}/` });
      file = join(file, "index.html");
      statSync(file);
    }
  } catch {
    return end(404);
  }
  response.writeHead(200, { "content-type": types[extname(file)] ?? "text/plain; charset=utf-8" });
  createReadStream(file).pipe(response);
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}/docs/roadmap/`));
