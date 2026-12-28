import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { findProjects } from "../../src/dashboard-data.ts";
import { serveDashboard } from "../../src/dashboard-server.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-dashboard-http-")));
Object.assign(process.env, {
  HOME: root,
  HC_SESSION: "churn-dashboard-http-test",
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
  // No `hc` is here.
  PATH: join(root, "bin"),
});
mkdirSync(join(root, "bin"));

function write(name: string, text: string) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

const assets = join(root, "assets");
for (const name of ["index.html","onboarding.html", "roadmap.html", "dashboard.css", "dashboard.js"]) {
  write(`assets/${name}`, `the ${name}`);
}
write("one/docs/roadmap/roadmap.json", '{"items":[],"project":"one"}');
write("two/docs/roadmap/roadmap.json", '{"items":[],"project":"two"}');
write("one/docs/a.md", "# a");
write("one/docs/page.html", "<script>alert(1)</script>");
write("one/docs/image.svg", "<svg/>");
write("one/spikes/b/REPORT.md", "# b");
write("one/secret", "secret");
write("outside/secret", "secret");
symlinkSync(join(root, "outside"), join(root, "one/docs/out"));
// Its whole `docs` leads out of the repository.
mkdirSync(join(root, "linked"));
symlinkSync(join(root, "outside"), join(root, "linked/docs"));
write(
  "config/config.yaml",
  `factories:\n${["one", "two", "linked"].map((name) => `  - path: ${JSON.stringify(join(root, name))}\n`).join("")}`,
);

let server: Server;
let port: number;
const keys: Record<string, string> = {};
before(async () => {
  for (const project of (await findProjects()).projects) keys[project.name] = project.key;
  server = await serveDashboard(0, assets);
  port = (server.address() as AddressInfo).port;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

/** Sends `path` as it is, which `fetch` would not. */
function get(path: string, options: { method?: string; to?: number; host?: string } = {}) {
  const { method = "GET", to = port, host = `127.0.0.1:${to}` } = options;
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    request({ host: "127.0.0.1", port: to, path, method, headers: { host } }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    }).on("error", reject).end();
  });
}

const found = async (path: string) => {
  const { status, body } = await get(path);
  assert.equal(status, 200, path);
  return body;
};

test("only the exact Host and GET are answered", async () => {
  for (const host of ["127.0.0.1", `127.0.0.1:${port + 1}`, `localhost:${port}`]) {
    assert.equal((await get("/", { host })).status, 403, host);
  }
  for (const method of ["POST", "HEAD"]) {
    const { status, headers } = await get("/", { method });
    assert.deepEqual([status, headers.allow], [405, "GET"], method);
  }
});

test("the pages, the assets and each project's roadmap are served", async () => {
  assert.equal(await found("/"), "the index.html");
  assert.equal(await found("/?at=1"), "the index.html");
  assert.equal(await found("/onboarding/"), "the onboarding.html");
  assert.equal(await found("/assets/dashboard.css"), "the dashboard.css");
  assert.equal(await found("/assets/dashboard.js"), "the dashboard.js");
  assert.equal(await found("/projects/churn/roadmap/"), "the roadmap.html");
  for (const name of ["one", "two"]) {
    assert.equal(await found(`/projects/${keys[name]}/roadmap/`), "the roadmap.html");
    assert.equal(JSON.parse(await found(`/projects/${keys[name]}/roadmap/roadmap.json`)).project, name);
  }
});

test("the onboarding page draws the guide, which leads with a project home", async () => {
  // This repository's own page and guide.
  const own = await serveDashboard(0);
  const to = (own.address() as AddressInfo).port;
  try {
    const page = await get("/onboarding/", { to });
    assert.equal(page.status, 200);
    assert.match(page.body, /data-files="\/projects\/churn\/files\/"/);
    assert.ok(page.body.includes("const SOURCE = `${FILES}docs/ONBOARDING.md`;"));
    const served = await get("/projects/churn/files/docs/ONBOARDING.md", { to });
    assert.equal(served.status, 200);
    const guide = readFileSync(new URL("../../../../docs/ONBOARDING.md", import.meta.url), "utf8");
    assert.equal(served.body, guide);

    const first = guide.split(/^## /m).find((section) => /^\d+\. /.test(section))!;
    for (const step of ['churn onboard "$REPO"', "project home", "apply --index", 'churn home approve "$REPO"']) {
      assert.ok(first.includes(step), step);
    }
    for (const step of ["churn home migrate", "churn home relink", "To undo", "adr/0069-project-homes-pin-declarations.md#rollout-and-undo"]) {
      assert.ok(guide.includes(step), step);
    }
  } finally {
    await new Promise((resolve) => own.close(resolve));
  }
});

test("files of docs and spikes are plain text", async () => {
  const files = `/projects/${keys.one}/files`;
  for (const [path, body] of [
    ["docs/a.md", "# a"],
    ["spikes/b/REPORT.md", "# b"],
    ["docs/page.html", "<script>alert(1)</script>"],
    ["docs/image.svg", "<svg/>"],
  ]) {
    const response = await get(`${files}/${path}`);
    assert.deepEqual([response.status, response.headers["content-type"], response.body],
      [200, "text/plain; charset=utf-8", body], path);
  }
});

test("nothing else is found", async () => {
  const files = `/projects/${keys.one}/files`;
  for (const path of [
    `${files}/../secret`,
    `${files}/docs/../secret`,
    `${files}/docs/%2e%2e/secret`,
    `${files}/docs%2f..%2fsecret`,
    `${files}/%2e%2e%2f%2e%2e%2foutside%2fsecret`,
    `${files}/docs/%`,
    `${files}/docs/a.md%00`,
    `${files}/docs/out/secret`,
    `/projects/${keys.linked}/files/docs/secret`,
    `${files}/docs`,
    `${files}/docs/roadmap/`,
    "/projects/nothing/roadmap/",
    `/projects/nothing/files/docs/a.md`,
    `/projects/${keys.one}/roadmap`,
    "/docs/roadmap/",
    "/docs/onboarding/",
    "/assets/../secret",
    "/constructor",
  ]) {
    const { status, body } = await get(path);
    assert.deepEqual([status, body], [404, "Not found\n"], path);
  }
});

test("the snapshot is JSON that nothing keeps or shares", async () => {
  const { status, headers, body } = await get("/snapshot.json");
  assert.equal(status, 200);
  assert.ok(Date.parse(JSON.parse(body).at));
  assert.equal(headers["content-type"], "application/json; charset=utf-8");
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.equal(headers["cross-origin-resource-policy"], "same-origin");
  assert.equal(
    headers["content-security-policy"],
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; " +
      "img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  assert.equal(headers["access-control-allow-origin"], undefined);
});

test("without hc the snapshot has the floor, and terminals that are not known", async () => {
  const snapshot = JSON.parse(await found("/snapshot.json"));
  for (const field of ["at", "warnings", "needs", "line", "landed", "allowance", "next", "roadmaps"]) {
    assert.ok(field in snapshot, field);
  }
  assert.deepEqual(snapshot.terminals.machines, [{
    name: "This machine", local: true, state: "unknown", live: null, finished: null,
    why: "hc is not on the PATH", terminals: [],
  }]);
  assert.ok(snapshot.terminals.problems.includes("hc is not on the PATH"));
});
