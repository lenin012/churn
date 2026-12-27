// The real git in throwaway repositories. The other tools are stubs, and `./env.ts` is left out: it runs the real hc.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadUserConfig } from "@sf/definition";
import { statePaths } from "@sf/journal";
import { createOrder, openDb } from "../src/db.ts";
import { adaptationGoal, renderStarter } from "../src/onboard-starter.ts";
import { inspect } from "../src/onboard.ts";

const inherited = { ...process.env };
const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "sfob-")));
const bin = join(root, "bin");
for (const name of Object.keys(process.env)) if (/^(HC_|SF_|XDG_|GIT_|CLAUDE|ANTHROPIC_)/.test(name)) delete process.env[name];
Object.assign(process.env, { HOME: join(root, "home"), PATH: bin, HC_SESSION: "sfob-test" });
Object.assign(process.env, { SF_STATE_DIR: join(root, "state"), SF_CONFIG_DIR: join(root, "config") });
Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
after(() => {
  for (const name of Object.keys(process.env)) if (!(name in inherited)) delete process.env[name];
  Object.assign(process.env, inherited);
  // What a hand-in starts in the background may still be writing.
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});
function write(dir: string, file: string, text: string) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}
mkdirSync(bin);
mkdirSync(process.env.HOME!);
for (const tool of ["git", "claude", "pi", "hc", "wt"])
  writeFileSync(join(bin, tool), `#!/bin/sh\n${tool === "git" ? `exec '${git}' "$@"` : "echo 1.0.0"}\n`, { mode: 0o755 });

const CONFIG = "accounts: { personal: {} }\n";
const config = (text: string) => write(process.env.SF_CONFIG_DIR!, "config.yaml", text);
const trusted: Record<string, { hasTrustDialogAccepted: boolean }> = {};
beforeEach(() => {
  rmSync(process.env.SF_STATE_DIR!, { recursive: true, force: true, maxRetries: 10 });
  config(CONFIG);
});
const run = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });

function makeRepo(name: string, trust = true) {
  const dir = join(root, name);
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  run(dir, "commit", "-q", "--allow-empty", "-m", "first");
  if (trust) trusted[dir] = { hasTrustDialogAccepted: true };
  write(process.env.HOME!, ".claude.json", JSON.stringify({ projects: trusted }));
  return dir;
}

async function passed(repo: string) {
  const result = await inspect({ repo });
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}
const todo = async (repo: string) => {
  const { write, commit, register, handIn } = await passed(repo);
  return [write, commit, register, handIn];
};
const writeAll = (dir: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
};

/** Every entry under `dir`, `.git` included, with its contents. */
function snapshot(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return [path, ...snapshot(path)];
    return [`${path}:${entry.isSymbolicLink() ? readlinkSync(path) : readFileSync(path).toString("base64")}`];
  });
}

/** A refusal, which must change nothing in the repository, the config or the state. */
async function refused(repo: string, problem: RegExp, options: { id?: string; account?: string } = {}) {
  const all = () => [repo, process.env.SF_CONFIG_DIR!, process.env.SF_STATE_DIR!].map(snapshot);
  const before = all();
  const result = await inspect({ repo, ...options });
  assert.ok(!result.ok, JSON.stringify(result));
  assert.match(result.problem, problem);
  assert.ok(result.next.includes(`sf onboard '${repo}'`), result.next);
  assert.deepEqual(all(), before);
}

function addOrder(project: string | undefined, factory: string, repo: string) {
  const db = openDb(statePaths(process.env, project).db);
  createOrder(db, { factory, repo, slug: "adapt-the-factory", title: "t", goal: "g", direct: false, definitionHash: "h" });
  db.close();
}

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const AUTHOR = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com" };
const cli = (input: string, ...args: string[]) =>
  spawnSync(process.execPath, [MAIN, "onboard", ...args], {
    input,
    encoding: "utf8",
    env: { ...process.env, ...AUTHOR, GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
  });

/** One scoped commit, one registration, and the one planned order with the fixed title and goal. */
async function onboarded(dir: string, id: string) {
  const files = Object.keys(await renderStarter({ id, account: "personal", owner: "local", name: id, target: "main" }));
  assert.equal(run(dir, "rev-list", "--count", "HEAD").trim(), "2");
  assert.deepEqual(run(dir, "diff-tree", "-r", "--name-only", "--no-commit-id", "HEAD").trim().split("\n"), files.sort());
  assert.equal(run(dir, "status", "--porcelain"), "");
  const { factories } = await loadUserConfig(process.env.SF_CONFIG_DIR!);
  assert.deepEqual(factories, [{ path: dir }]);
  const db = openDb(statePaths(process.env, id).db);
  const orders = db.prepare("SELECT order_id, title, goal FROM orders").all().map((row) => ({ ...row }));
  db.close();
  const title = "Adapt the factory to this repository";
  assert.deepEqual(orders, [{ order_id: `${id}/adapt-the-factory`, title, goal: await adaptationGoal() }]);
}

test("--yes onboards a repository once, and then there is nothing to change", async () => {
  const dir = makeRepo("full");
  const first = cli("", dir, "--yes");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Nothing is pushed\.[\s\S]*full\/adapt-the-factory\nWatch it with `sf roster --json`/);
  await onboarded(dir, "full");

  const again = cli("", dir);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^No changes: full\/adapt-the-factory\n/);
  await onboarded(dir, "full");
});

test("y at the question onboards", async () => {
  const dir = makeRepo("asked");
  const result = cli("y\n", dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Proceed\? \[y\/N\]/);
  await onboarded(dir, "asked");
});

test("n, the end of the input, and an unsupported option change nothing", () => {
  const dir = makeRepo("declined");
  const all = () => [dir, process.env.SF_CONFIG_DIR!].map(snapshot);
  const before = all();
  for (const input of ["n\n", ""]) {
    const result = cli(input, dir);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Nothing was changed/);
  }
  const refusal = cli("", dir, "--yes", "--json");
  assert.equal(refusal.status, 1);
  assert.match(refusal.stderr, /usage:/);
  assert.deepEqual(all(), before);
  assert.ok(!existsSync(process.env.SF_STATE_DIR!));
});

test("each step is reported until it is done, and nothing is written", async () => {
  const dir = makeRepo("steps");
  const before = snapshot(dir);
  const plan = await passed(dir);
  assert.deepEqual(await todo(dir), [true, true, true, true]);
  assert.equal(plan.orderId, "steps/adapt-the-factory");
  assert.equal(plan.head, run(dir, "rev-parse", "HEAD").trim());
  assert.deepEqual(snapshot(dir), before);
  assert.ok(!existsSync(process.env.SF_STATE_DIR!));

  writeAll(dir, plan.files);
  assert.deepEqual(await todo(dir), [false, true, true, true]);
  run(dir, "add", ".factory");
  assert.deepEqual(await todo(dir), [false, true, true, true]);
  run(dir, "commit", "-q", "-m", "starter");
  assert.deepEqual(await todo(dir), [false, false, true, true]);

  const alias = join(root, "steps-alias");
  symlinkSync(dir, alias);
  config(`${CONFIG}factories: [{ path: '${alias}' }]\n`);
  addOrder("steps", "steps", dir);
  const state = snapshot(process.env.SF_STATE_DIR!);
  assert.deepEqual(await todo(dir), [false, false, false, false]);
  assert.deepEqual(snapshot(process.env.SF_STATE_DIR!), state);
});

test("dirt, and a .factory that is not exactly the starter, are refused", async () => {
  const dir = makeRepo("differs");
  const { files } = await passed(dir);
  const file = ".factory/factory.yaml";
  const path = join(dir, file);
  const cases: [RegExp, () => unknown][] = [
    [/\?\? new\.txt/, () => write(dir, "new.txt", "new\n")],
    [/A {2}new\.txt/, () => (write(dir, "new.txt", "new\n"), run(dir, "add", "new.txt"))],
    [/factory\.yaml differs/, () => write(dir, file, "other\n")],
    [/factory\.yaml is missing/, () => rmSync(path)],
    [/factory\.yaml is a symbolic link/, () => (rmSync(path), symlinkSync(join(root, "nowhere"), path))],
    [/extra\.md is not a file of the starter/, () => write(dir, ".factory/extra.md", "extra\n")],
    [/empty is an empty folder/, () => mkdirSync(join(dir, ".factory/empty"))],
  ];
  for (const [problem, change] of cases) {
    writeAll(dir, files);
    change();
    await refused(dir, problem);
    run(dir, "reset", "-q");
    run(dir, "clean", "-q", "-f", "-d");
  }
});

test("a committed starter that is gone or changed in the index, and an ignored one, are refused", async () => {
  const dir = makeRepo("tracked");
  const { files } = await passed(dir);
  write(dir, ".git/info/exclude", ".factory/\n");
  await refused(dir, /ignores/);
  writeAll(dir, files);
  await refused(dir, /ignores/);

  run(dir, "add", "-f", ".factory");
  run(dir, "commit", "-q", "-m", "starter");
  write(dir, ".factory/factory.yaml", "other\n");
  run(dir, "add", "-u");
  writeAll(dir, files);
  await refused(dir, /has changes/);
  run(dir, "reset", "-q");
  rmSync(join(dir, ".factory"), { recursive: true });
  await refused(dir, / D \.factory/);
});

test("preflight refusals pass through: used id, account and trust", async () => {
  const other = makeRepo("other");
  write(other, ".factory/factory.yaml", "x-sf:\n  id: taken\n");
  const dir = makeRepo("plain");
  config(`${CONFIG}factories: [{ path: '${other}' }]\n`);
  await refused(dir, /already used/, { id: "taken" });
  config("accounts: { a: {}, b: {} }\n");
  await refused(dir, /More than one account/);
  await refused(dir, /not in the user config/, { account: "c" });
  config(CONFIG);
  await refused(makeRepo("untrusted", false), /not trusted/);
});

test("another repository's order is refused by its exact id, or by its slug where the new order goes", async () => {
  const dir = makeRepo("collide");
  addOrder(undefined, "else", "/elsewhere");
  assert.equal((await passed(dir)).handIn, true);
  addOrder("collide", "else", "/elsewhere");
  await refused(dir, /else\/adapt-the-factory of \/elsewhere/);
  addOrder(undefined, "collide", "/elsewhere");
  await refused(dir, /collide\/adapt-the-factory for another repository/);
});

test("a store that cannot be read or is newer is refused and left as it is", async () => {
  const dir = makeRepo("broken");
  const path = statePaths(process.env).db;
  write(dirname(path), "sf.sqlite", "not a database, but long enough to be read as one ".repeat(20));
  await refused(dir, /cannot be read/);
  rmSync(path);
  const db = openDb(path);
  db.exec("UPDATE schema_version SET version = 100000");
  db.close();
  await refused(dir, /newer than this sf/);
});
