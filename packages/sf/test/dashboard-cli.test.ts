// The real `sf dashboard` command with the shipped pages, in throwaway directories.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { statePaths } from "@sf/journal";
import { createOrder, migrations, openDb } from "../src/db.ts";

const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-dashboard-cli-")));
const repo = join(root, "project");
const env = {
  PATH: process.env.PATH!,
  HOME: root,
  SF_STATE_DIR: join(root, "state"),
  SF_CONFIG_DIR: join(root, "config"),
  HC_SESSION: "sf-dashboard-cli-test",
};

mkdirSync(join(repo, "docs/roadmap"), { recursive: true });
writeFileSync(join(repo, "docs/roadmap/roadmap.json"), '{"items":[{"id":"a","title":"The a","stage":"next"}]}');
mkdirSync(env.SF_CONFIG_DIR);
writeFileSync(join(env.SF_CONFIG_DIR, "config.yaml"), `factories:\n  - path: ${JSON.stringify(repo)}\n`);

const healthy = openDb(statePaths(env).db);
createOrder(healthy, { factory: "t", repo, slug: "one", title: "The one", goal: "g", direct: false, definitionHash: "" });
healthy.close();
const olderPath = statePaths(env, "older").db;
openDb(olderPath).close();
const older = new DatabaseSync(olderPath);
older.prepare("UPDATE schema_version SET version = ?").run(migrations.length - 1);
older.close();

const sf = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: "utf8", timeout: 30_000 });

let server: ChildProcess | undefined;
let address: string;

before(async () => {
  server = spawn(process.execPath, [cli, "dashboard", "--port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  address = await new Promise<string>((resolve, reject) => {
    let output = "";
    let errors = "";
    server!.stderr!.on("data", (chunk) => (errors += chunk));
    server!.stdout!.on("data", (chunk) => {
      output += chunk;
      if (output.includes("\n")) resolve(output.split("\n")[0]!);
    });
    server!.on("exit", (code) => reject(new Error(`sf dashboard exited ${code}: ${errors}`)));
  });
}, { timeout: 30_000 });
after(() => {
  server?.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
});

async function found(path: string) {
  const response = await fetch(new URL(path, address));
  assert.equal(response.status, 200, path);
  return response.text();
}

test("it prints the address of the floor, with Floor first in the nav", async () => {
  assert.match(address, /^http:\/\/127\.0\.0\.1:[1-9]\d*\/$/);
  const floor = await found("/");
  assert.match(floor, /data-page="floor"/);
  assert.match(floor, /<nav[^>]*>\s*<a href="\/" aria-current="page">Floor<\/a>/);
  await found("/assets/dashboard.js");
  await found("/assets/dashboard.css");
});

test("a registered project's roadmap and the onboarding guide are served", async () => {
  const snapshot = JSON.parse(await found("/snapshot.json"));
  const { link } = snapshot.next[0];
  assert.match(await found(link), /<title>Roadmap<\/title>/);
  assert.equal(JSON.parse(await found(`${link}roadmap.json`)).items[0].id, "a");
  assert.match(await found("/onboarding/"), /<title>Onboarding<\/title>/);
  assert.match(await found("/projects/sf/files/docs/ONBOARDING.md"), /^# Onboarding/);
});

test("an older database is warned of beside a healthy project's data", async () => {
  const { warnings, line } = JSON.parse(await found("/snapshot.json"));
  assert.ok(warnings.some((warning: string) => warning.includes(olderPath) && warning.includes("sf reconcile")));
  assert.deepEqual(line.map((row: { title: string }) => row.title), ["The one"]);
});

test("the retired URLs are gone", async () => {
  for (const path of ["/docs/roadmap/", "/docs/onboarding/"]) {
    assert.equal((await fetch(new URL(path, address))).status, 404, path);
  }
});

test("a bad port, argument or option is refused", () => {
  for (const args of [
    ["dashboard", "--port", "x"],
    ["dashboard", "--port", "1.5"],
    ["dashboard", "--port", "70000"],
    ["dashboard", "--port", ""],
    ["dashboard", "--port=-1"],
    ["dashboard", "extra"],
    ["dashboard", "--json"],
    ["factories", "--json", "--port", "0"],
  ]) {
    assert.equal(sf(...args).status, 1, args.join(" "));
  }
});

test("a port in use is named with --port", () => {
  const { status, stderr } = sf("dashboard", "--port", new URL(address).port);
  assert.equal(status, 1);
  assert.match(stderr, /--port/);
});
