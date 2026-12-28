// The real `churn dashboard` command with the shipped pages, in throwaway directories.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync,mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { statePaths } from "@churn/journal";
import { createOrder, migrations, openDb } from "../../src/db.ts";

const cli = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-dashboard-cli-")));
const repo = join(root, "project");
const bin = join(root, "bin");
const env = {
  // The stub `hc` comes first, so that no case reaches the installed one.
  PATH: `${bin}:${process.env.PATH}`,
  HOME: root,
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
  HC_SESSION: "churn-dashboard-cli-test",
};

const hcDir = join(root, "hc");
mkdirSync(hcDir);
mkdirSync(bin);
// A flag file in `hcDir` makes a command hang or fail. /bin/sh, because Node is too slow to start for the deadline.
writeFileSync(join(bin, "hc"), `#!/bin/sh
cd '${hcDir}' || exit 2
echo "$HC_SESSION $*" >> log
hang() { echo $$ >> pids; exec /bin/sleep 30; }
case "$*" in
  "ls --all --json") [ -e hang-ls ] && hang; exec /bin/cat ls.json ;;
  "machine ls --json") [ -e fail-machines ] && exit 1; exec /bin/cat machines.json ;;
  "get "*" --json") [ -e hang-get ] && hang; exec /bin/cat "get-$(printf %s "$2" | /usr/bin/tr / _).json" ;;
esac
exit 2
`, { mode: 0o755 });

const SECRET = "do-not-serve-this";
const hidden = { argv: [SECRET], env: { TOKEN: SECRET } };
const terminal = (address: string, cwd = root, state = "live") =>
  ({ address, state, name: address, cwd, ...hidden, status: { state: "working", msg: SECRET } });

/** What the stub answers from now on. */
function hcAnswers(terminals: ReturnType<typeof terminal>[], ...flags: string[]) {
  for (const flag of ["hang-ls", "hang-get", "fail-machines"]) rmSync(join(hcDir, flag), { force: true });
  for (const flag of flags) writeFileSync(join(hcDir, flag), "");
  writeFileSync(join(hcDir, "ls.json"), JSON.stringify({ terminals }));
  const machines = [["box", "connected"], ["down", "unreachable"], ["idle", "connected"]]
    .map(([name, state]) => ({ name, state }));
  writeFileSync(join(hcDir, "machines.json"), JSON.stringify({ machines }));
  for (const { address, status } of terminals) {
    writeFileSync(
      join(hcDir, `get-${address.replaceAll("/", "_")}.json`),
      JSON.stringify({ ...hidden, status, labels: { unrelated: SECRET } }),
    );
  }
}

const healthyTerminals = [
  terminal("home"),
  terminal("inner", `${root}/work`),
  terminal("sibling", `${root}-other`),
  terminal("done", root, "finished"),
  terminal("box/far", `${root}/work`),
  terminal("box/done", root, "finished"),
  terminal("box/older", root, "finished"),
];
hcAnswers(healthyTerminals);

/** A whole roadmap that the Roadmap page can draw, with at most one item. */
const roadmapOf = (title: string, item?: { id: string; stage: string }) => JSON.stringify({
  title,
  updated: "2026-01-01",
  intro: "An intro.",
  stages: ["evaluate", "later", "next", "running", "done"].map((id) => ({ id, name: id, note: "A note." })),
  themes: [{ id: "floor", name: "The floor" }],
  kinds: [{ id: "feature", name: "Feature" }],
  items: item ? [{ ...item, title: `The ${item.id}`, theme: "floor", kind: "feature", summary: "A summary." }] : [],
});

/** A checkout in the test root, with `roadmap` as its roadmap file when given. */
function checkout(name: string, roadmap?: string) {
  const path = join(root, name);
  mkdirSync(join(path, "docs/roadmap"), { recursive: true });
  if (roadmap !== undefined) writeFileSync(join(path, "docs/roadmap/roadmap.json"), roadmap);
  return path;
}

function register(...paths: string[]) {
  const factories = paths.map((path) => `  - path: ${JSON.stringify(path)}\n`).join("");
  writeFileSync(join(env.CHURN_CONFIG_DIR, "config.yaml"), `factories:\n${factories}`);
}

const projectRoadmap = roadmapOf("project", { id: "a", stage: "next" });
checkout("project", projectRoadmap);
mkdirSync(env.CHURN_CONFIG_DIR);
register(repo);

const healthy = openDb(statePaths(env).db);
createOrder(healthy, { factory: "t", repo, slug: "one", title: "The one", goal: "g", direct: false, definitionHash: "" });
healthy.close();
const olderPath = statePaths(env, "older").db;
openDb(olderPath).close();
const older = new DatabaseSync(olderPath);
older.prepare("UPDATE schema_version SET version = ?").run(migrations.length - 1);
older.close();

const churn = (...args: string[]) =>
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
    server!.on("exit", (code) => reject(new Error(`churn dashboard exited ${code}: ${errors}`)));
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
  assert.match(floor, /<nav[^>]*>\s*<span class="brand">Churn [\s\S]*?<\/span>\s*<a href="\/" aria-current="page">Floor<\/a>/);
  await found("/assets/dashboard.js");
  await found("/assets/dashboard.css");
});

test("a registered project's roadmap and the onboarding guide are served", async () => {
  const snapshot = JSON.parse(await found("/snapshot.json"));
  const { link } = snapshot.next[0];
  assert.match(await found(link), /<title>Roadmap<\/title>/);
  assert.equal(JSON.parse(await found(`${link}roadmap.json`)).items[0].id, "a");
  assert.match(await found("/onboarding/"), /<title>Onboarding<\/title>/);
  assert.match(await found("/projects/churn/files/docs/ONBOARDING.md"), /^# Onboarding/);
});

const namesOf = (entries: { project: string }[]) => entries.map((entry) => entry.project);

test("the snapshot lists each roadmap that reads, and Onboarding's targets do not depend on the list", async (t) => {
  t.after(() => {
    register(repo);
    checkout("project", projectRoadmap);
  });
  const contents: Record<string, string> = {
    project: projectRoadmap,
    empty: roadmapOf("empty"),
    finished: roadmapOf("finished", { id: "b", stage: "done" }),
  };
  const empty = checkout("empty", contents.empty);
  const finished = checkout("finished", contents.finished);
  const absent = checkout("absent");
  const malformed = checkout("malformed", "{");

  register(repo, empty, finished, absent, malformed);
  const several = JSON.parse(await found("/snapshot.json"));
  assert.deepEqual(namesOf(several.roadmaps), ["project", "empty", "finished"]);
  for (const { project, link } of several.roadmaps) {
    assert.match(link, new RegExp(`^/projects/${project}-[0-9a-f]{8}/roadmap/$`));
    assert.match(await found(link), /<title>Roadmap<\/title>/);
    assert.equal(await found(`${link}roadmap.json`), contents[project]);
  }
  assert.deepEqual(namesOf(several.next), ["project"]);
  assert.deepEqual(
    several.warnings.filter((warning: string) => warning.includes("does not parse")),
    ["The roadmap of malformed does not parse."],
  );

  register(repo, absent, malformed);
  assert.deepEqual(namesOf(JSON.parse(await found("/snapshot.json")).roadmaps), ["project"]);

  // The database has an order of `project`, so it stays known without its roadmap.
  rmSync(join(repo, "docs/roadmap/roadmap.json"));
  assert.deepEqual(JSON.parse(await found("/snapshot.json")).roadmaps, []);

  const onboarding = await found("/onboarding/");
  assert.doesNotMatch(onboarding, /%FILES%|%ROADMAP%/);
  const [, files, roadmap] = /<body data-files="([^"]*)" data-roadmap="([^"]*)">/.exec(onboarding) ?? [];
  assert.equal(files, "/projects/churn/files/");
  assert.equal(roadmap, "/projects/churn/roadmap/");
  const own = (path: string) => readFileSync(new URL(`../../../../docs/${path}`, import.meta.url), "utf8");
  assert.equal(await found(`${files}docs/ONBOARDING.md`), own("ONBOARDING.md"));
  assert.equal(await found(`${roadmap}roadmap.json`), own("roadmap/roadmap.json"));
});

test("an older database is warned of beside a healthy project's data", async () => {
  const { warnings, line } = JSON.parse(await found("/snapshot.json"));
  assert.ok(warnings.some((warning: string) => warning.includes(olderPath) && warning.includes("churn reconcile")));
  assert.deepEqual(line.map((row: { title: string }) => row.title), ["The one"]);
});

const linesOf = (name: string) => {
  const path = join(hcDir, name);
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
};
const session = (command: string) => `${env.HC_SESSION} ${command} --json`;
const gets = () => linesOf("log").filter((line) => line.startsWith(`${env.HC_SESSION} get `));

/**
 * The snapshot, asked again while a loaded machine has not let the stub get as far as `ready` needs. `always` holds on
 * every try, and the caller's assertions judge the last one.
 */
async function snapshotWhen(ready: (snapshot: any) => boolean, always = () => {}) {
  for (let tries = 1; ; tries++) {
    for (const name of ["log", "pids"]) rmSync(join(hcDir, name), { force: true });
    const body = await found("/snapshot.json");
    for (const pid of linesOf("pids")) assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
    always();
    const snapshot = JSON.parse(body);
    if (tries === 5 || ready(snapshot)) return { body, snapshot, ...snapshot.terminals };
  }
}

const summaryOf = (machines: any[]) => machines.map((machine) =>
  [machine.name, machine.local, machine.state, machine.live, machine.finished, machine.why]);

test("the snapshot has each machine's live terminals and nothing secret", async () => {
  hcAnswers(healthyTerminals);
  const { body, machines, problems } = await snapshotWhen(({ terminals }) => !terminals.problems.length);
  assert.deepEqual(problems, []);
  assert.deepEqual(summaryOf(machines), [
    ["This machine", true, "connected", 3, 1, null],
    ["box", false, "connected", 1, 2, null],
    ["down", false, "unreachable", null, null, "the machine is unreachable"],
    ["idle", false, "connected", 0, 0, null],
  ]);
  assert.deepEqual(
    machines.flatMap((machine: any) => machine.terminals.map((row: any) => [row.address, row.cwd])),
    [["home", "~"], ["inner", "~/work"], ["sibling", `${root}-other`], ["box/far", `${root}/work`]],
  );
  assert.ok(!body.includes(SECRET));
  assert.deepEqual(linesOf("log").toSorted(), [
    ...["get box/far", "get home", "get inner", "get sibling"].map(session),
    session("ls --all"),
    session("machine ls"),
  ]);
});

test("stalled details are four at most and end with the deadline", async () => {
  hcAnswers(Array.from({ length: 12 }, (_, i) => terminal(`t${i}`)), "hang-get");
  const { snapshot, machines, problems } = await snapshotWhen(
    () => gets().length === 4 && linesOf("pids").length === 4,
    () => assert.ok(gets().length <= 4),
  );
  assert.equal(gets().length, 4);
  assert.equal(linesOf("pids").length, 4);
  assert.equal(machines[0].terminals.length, 12);
  assert.deepEqual(problems, ["The details of 12 of 12 terminals were not read."]);
  assert.deepEqual(snapshot.line.map((row: { title: string }) => row.title), ["The one"]);
  assert.deepEqual(namesOf(snapshot.roadmaps), ["project"]);
});

test("a listing that hangs leaves the discovered machines", async () => {
  hcAnswers([], "hang-ls");
  const late = "hc did not answer in time";
  const { machines, problems } = await snapshotWhen(
    ({ terminals }) => terminals.machines.length === 4 && linesOf("pids").length === 1,
  );
  assert.equal(linesOf("pids").length, 1);
  assert.deepEqual(problems, [late]);
  assert.deepEqual(summaryOf(machines), [
    ["This machine", true, "unknown", null, null, late],
    ["box", false, "connected", null, null, late],
    ["down", false, "unreachable", null, null, late],
    ["idle", false, "connected", null, null, late],
  ]);
});

test("a failed machine discovery leaves the listed terminals", async () => {
  hcAnswers(healthyTerminals, "fail-machines");
  const { machines, problems } = await snapshotWhen(({ terminals }) => terminals.problems.length === 1);
  assert.deepEqual(problems, ["Machines could not be discovered: hc failed"]);
  assert.deepEqual(summaryOf(machines), [
    ["This machine", true, "connected", 3, 1, null],
    ["box", false, "unknown", 1, 2, null],
  ]);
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
    assert.equal(churn(...args).status, 1, args.join(" "));
  }
});

test("a port in use is named with --port", () => {
  const { status, stderr } = churn("dashboard", "--port", new URL(address).port);
  assert.equal(status, 1);
  assert.match(stderr, /--port/);
});
