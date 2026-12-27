// The real git in throwaway repositories. The other tools are stubs, and `./env.ts` is left out: it runs the real hc.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadUserConfig } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { createOrder, openDb } from "../src/db.ts";
import { adaptationGoal, renderStarter } from "../src/onboard-starter.ts";
import { inspect } from "../src/onboard.ts";

const inherited = { ...process.env };
const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "sfob-")));
const bin = join(root, "bin");
for (const name of Object.keys(process.env)) if (/^(HC_|SF_|XDG_|GIT_|CLAUDE|ANTHROPIC_)/.test(name)) delete process.env[name];
Object.assign(process.env, { HOME: join(root, "home"), PATH: bin, HC_SESSION: "sfob-test" });
Object.assign(process.env, { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: join(root, "config") });
Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
after(() => {
  for (const name of Object.keys(process.env)) if (!(name in inherited)) delete process.env[name];
  Object.assign(process.env, inherited);
  rmSync(root, { recursive: true, force: true });
});
function write(dir: string, file: string, text: string) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}
mkdirSync(bin);
mkdirSync(process.env.HOME!);
const script = (path: string, body: string) => writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
for (const tool of ["claude", "pi", "hc"]) script(join(bin, tool), "echo 1.0.0");
script(join(bin, "git"), `exec '${git}' "$@"`);
// The definition loader asks wt for the default branch.
script(join(bin, "wt"), 'if [ "$1" = --version ]; then echo 1.0.0; else echo "${SFOB_BRANCH:-main}"; fi');

const CONFIG = "accounts: { personal: {} }\n";
const config = (text: string) => write(process.env.CHURN_CONFIG_DIR!, "config.yaml", text);
const trusted: Record<string, { hasTrustDialogAccepted: boolean }> = {};
beforeEach(() => {
  rmSync(process.env.CHURN_STATE_DIR!, { recursive: true, force: true });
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
  const all = () => [repo, process.env.CHURN_CONFIG_DIR!, process.env.CHURN_STATE_DIR!].map(snapshot);
  const before = all();
  const result = await inspect({ repo, ...options });
  assert.ok(!result.ok, JSON.stringify(result));
  assert.match(result.problem, problem);
  assert.ok(result.next.includes(`churn onboard '${repo}'`), result.next);
  assert.deepEqual(all(), before);
}

function addOrder(project: string | undefined, factory: string, repo: string) {
  const db = openDb(statePaths(process.env, project).db);
  createOrder(db, { factory, repo, slug: "adapt-the-factory", title: "t", goal: "g", direct: false, definitionHash: "h" });
  db.close();
}

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const AUTHOR = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com" };
// A hand-in starts a detached lead or wake, which would outlive its test and run a pi found beside Node, ahead of the
// stub. This preload, which they inherit, ends them before they do anything.
const IDLE = `if (["lead-run", "wake-run"].includes(process.argv[2])) process.exit(0);`;
const withPreload = (preload: string) => (input: string, ...args: string[]) =>
  spawnSync(process.execPath, [MAIN, "onboard", ...args], {
    input,
    encoding: "utf8",
    env: {
      ...process.env,
      ...AUTHOR,
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(preload)}`,
    },
  });
const cli = withPreload(IDLE);
/** The same, with the input marked as a terminal's. */
const inTerminal = withPreload(`${IDLE} if (process.argv[2] === "onboard") process.stdin.isTTY = true;`);

/** The orders and the intake events of a factory's records. */
function records(id: string) {
  const db = openDb(statePaths(process.env, id).db);
  const all = (sql: string) => db.prepare(sql).all().map((row) => ({ ...row }));
  const orders = all("SELECT order_id, title, goal FROM orders");
  const intake = all("SELECT order_id, payload FROM events WHERE kind = 'input'");
  db.close();
  return { orders, intake };
}

/** One scoped commit, one registration, and the one planned order with the fixed title and goal. */
async function onboarded(dir: string, id: string, registered = dir) {
  const files = Object.keys(await renderStarter({ id, account: "personal", owner: "local", name: id, target: "main" }));
  assert.equal(run(dir, "rev-list", "--count", "HEAD").trim(), "2");
  assert.deepEqual(run(dir, "diff-tree", "-r", "--name-only", "--no-commit-id", "HEAD").trim().split("\n"), files.sort());
  assert.equal(run(dir, "status", "--porcelain"), "");
  const { factories } = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  assert.deepEqual(factories, [{ path: registered }]);
  const orderId = `${id}/adapt-the-factory`;
  const goal = await adaptationGoal();
  assert.deepEqual(records(id), {
    orders: [{ order_id: orderId, title: "Adapt the factory to this repository", goal }],
    intake: [{ order_id: orderId, payload: JSON.stringify({ text: goal, direct: false }) }],
  });
}

test("--yes onboards a repository once, and then there is nothing to change", async () => {
  const dir = makeRepo("full");
  const first = cli("", dir, "--yes");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Nothing is pushed\.[\s\S]*full\/adapt-the-factory\nWatch it with `churn roster --json`/);
  await onboarded(dir, "full");
  const stable = () => [run(dir, "rev-parse", "HEAD"), snapshot(process.env.CHURN_CONFIG_DIR!), records("full")];
  const before = stable();

  const again = cli("", dir);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^No changes: full\/adapt-the-factory\n/);
  assert.deepEqual(stable(), before);
  await onboarded(dir, "full");
});

const WRITE = "write the starter in .factory/";
const COMMIT = "commit .factory/ on main";
const REGISTER = "register the factory";
const HAND_IN = 'hand in the order "Adapt the factory to this repository"';
const effects = (stdout: string) => stdout.split("\n").filter((line) => line.startsWith("  - ")).map((line) => line.slice(4));
const commits = (dir: string) => run(dir, "rev-list", "--count", "HEAD").trim();

async function starter(dir: string, step: "untracked" | "staged" | "committed") {
  writeAll(dir, (await passed(dir)).files);
  if (step !== "untracked") run(dir, "add", ".factory");
  if (step === "committed") run(dir, "commit", "-q", "-m", "starter");
}

/** Runs again and expects only `missing` to be done. */
function resumed(dir: string, id: string, missing: string[]) {
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(effects(result.stdout), missing);
  assert.ok(result.stdout.includes(`\n${id}/adapt-the-factory\n`), result.stdout);
}

for (const [step, id] of [["untracked", "loose"], ["staged", "staged"], ["committed", "kept"]] as const)
  test(`an exact ${step} starter is resumed`, async () => {
    const dir = makeRepo(id);
    await starter(dir, step);
    resumed(dir, id, [...(step === "committed" ? [] : [COMMIT]), REGISTER, HAND_IN]);
    await onboarded(dir, id);
  });

for (const [how, id] of [["its path", "listed"], ["a symbolic link", "linked"]] as const)
  test(`a repository registered by ${how} only has its order handed in`, async () => {
    const dir = makeRepo(id);
    await starter(dir, "committed");
    let registered = dir;
    if (id === "linked") symlinkSync(dir, (registered = join(root, "linked-alias")));
    config(`${CONFIG}factories: [{ path: '${registered}' }]\n`);
    const before = snapshot(process.env.CHURN_CONFIG_DIR!);
    resumed(dir, id, [HAND_IN]);
    assert.deepEqual(snapshot(process.env.CHURN_CONFIG_DIR!), before);
    await onboarded(dir, id, registered);
  });

test("an order that exists only has its registration done", async () => {
  const dir = makeRepo("ordered");
  await starter(dir, "committed");
  addOrder("ordered", "ordered", dir);
  const before = records("ordered");
  resumed(dir, "ordered", [REGISTER]);
  assert.deepEqual(records("ordered"), before);
  assert.deepEqual((await loadUserConfig(process.env.CHURN_CONFIG_DIR!)).factories, [{ path: dir }]);
  assert.equal(commits(dir), "2");
});

// The records are made here, so that no process that an onboarding started is writing beside these runs.
test("a complete onboarding changes no file", async () => {
  const dir = makeRepo("complete");
  await starter(dir, "committed");
  config(`${CONFIG}factories: [{ path: '${dir}' }]\n`);
  addOrder("complete", "complete", dir);
  const all = () => [dir, process.env.CHURN_CONFIG_DIR!, process.env.CHURN_STATE_DIR!, process.env.HOME!].map(snapshot);
  const before = all();
  for (const args of [[], ["--yes"]]) {
    const result = cli("", dir, ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^No changes: complete\/adapt-the-factory\n/);
    assert.deepEqual(all(), before);
  }
});

/** A run that fails before it registers or hands in anything. */
function stopped(dir: string, problem: RegExp) {
  const before = snapshot(process.env.CHURN_CONFIG_DIR!);
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, problem);
  assert.deepEqual(snapshot(process.env.CHURN_CONFIG_DIR!), before);
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));
}

const preCommit = (dir: string, body: string) => {
  mkdirSync(join(dir, ".git/hooks"), { recursive: true });
  script(join(dir, ".git/hooks/pre-commit"), body);
};

test("a failing pre-commit hook stops the onboarding, and runs again once repaired", async () => {
  const dir = makeRepo("hooked");
  preCommit(dir, "echo hook-says-no >&2\nexit 1");
  stopped(dir, /could not commit the starter:\n[\s\S]*hook-says-no[\s\S]*then run `churn onboard/);
  assert.equal(commits(dir), "1");

  const marker = join(root, "hook-ran");
  preCommit(dir, `echo ran >> '${marker}'`);
  resumed(dir, "hooked", [COMMIT, REGISTER, HAND_IN]);
  assert.equal(readFileSync(marker, "utf8"), "ran\n");
  await onboarded(dir, "hooked");
});

test("a hook that adds to the commit is reported, and nothing follows", () => {
  const dir = makeRepo("dirtied");
  preCommit(dir, "echo extra > extra.txt\ngit add extra.txt");
  stopped(dir, /did not leave exactly the starter on main/);
  assert.equal(commits(dir), "2");
  assert.match(run(dir, "ls-tree", "--name-only", "HEAD"), /^extra\.txt$/m);
});

test("signing that fails stops the commit", () => {
  const dir = makeRepo("unsigned");
  const signer = join(root, "no-signer");
  script(signer, "echo no-signing-key >&2\nexit 1");
  run(dir, "config", "commit.gpgsign", "true");
  run(dir, "config", "gpg.program", signer);
  stopped(dir, /could not commit the starter:\n[\s\S]*failed to sign the data/);
  assert.equal(commits(dir), "1");
});

test("a definition that does not load is reported and not committed", () => {
  const dir = makeRepo("unloaded");
  process.env.SFOB_BRANCH = "other";
  try {
    stopped(dir, /error: \.factory\/factory\.yaml\/x-churn\/merge\/target: .*"other"[\s\S]*does not load/);
  } finally {
    delete process.env.SFOB_BRANCH;
  }
  assert.equal(commits(dir), "1");
  assert.equal(run(dir, "diff", "--cached", "--name-only"), "");
});

test("onboarding leaves the refs of origin as they are", async () => {
  const dir = makeRepo("pushed");
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  run(dir, "remote", "add", "origin", origin);
  run(dir, "push", "-q", "origin", "main");
  run(dir, "remote", "set-head", "origin", "main");
  const refs = run(origin, "for-each-ref");
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(commits(dir), "2");
  assert.equal(run(origin, "for-each-ref"), refs);
});

test("y at the question onboards, and piped input is not asked for a side", async () => {
  const dir = makeRepo("asked");
  const result = cli("y\n", dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Proceed\? \[y\/N\]/);
  assert.doesNotMatch(result.stdout, /Side of this installation/);
  assert.match(result.stderr, /No side is declared/);
  assert.doesNotMatch(configText(), /side:/);
  await onboarded(dir, "asked");
});

test("in a terminal, an empty answer goes on without a side", async () => {
  const dir = makeRepo("noside");
  const result = inTerminal("\ny\n", dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Side of this installation[\s\S]*Proceed\? \[y\/N\]/);
  assert.match(result.stderr, /No side is declared/);
  assert.doesNotMatch(configText(), /side:/);
  await onboarded(dir, "noside");
});

test("n, the end of the input, and an unsupported option change nothing", () => {
  const dir = makeRepo("declined");
  const all = () => [dir, process.env.CHURN_CONFIG_DIR!].map(snapshot);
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
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));
});

const SIGN_IN = join(root, "signin");
write(SIGN_IN, "auth.json", "{}\n");

/** A config that is ready for a side: a sign-in for pi, and a tree over every repository. */
const ready = (head = "", signIn = true) =>
  `${head}accounts: { personal: {${signIn ? ` piSignInDir: '${SIGN_IN}' ` : ""}} }\n` +
  `trees: [{ path: '${root}', accounts: [personal] }]\n`;
const configText = () => readFileSync(join(process.env.CHURN_CONFIG_DIR!, "config.yaml"), "utf8");

test("in a terminal, n and the end of the input at either question change nothing", () => {
  const dir = makeRepo("unsure");
  config(ready());
  const all = () => [dir, process.env.CHURN_CONFIG_DIR!].map(snapshot);
  const before = all();
  for (const input of ["", "\n", "\nn\n", "personal\n", "personal\nn\n"]) {
    const result = inTerminal(input, dir);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Side of this installation[\s\S]*Nothing was changed/);
  }
  assert.deepEqual(all(), before);
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));
});

for (const [how, id, start, input, args] of [
  ["the question", "byasking", inTerminal, "personal\ny\n", []],
  ["the flag", "byflag", cli, "", ["--side", "personal", "--yes"]],
] as const)
  test(`${how} sets the side once, and keeps the rest of the config`, async () => {
    const dir = makeRepo(id);
    config(ready("# mine\nmaxWorkers: 2 # the cap\n"));
    const result = start(input, dir, ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(effects(result.stdout).includes("declare this installation's side: personal"), result.stdout);
    assert.doesNotMatch(result.stderr, /No side is declared/);
    await onboarded(dir, id);
    for (const kept of ["# mine", "# the cap", "piSignInDir", "trees:"]) assert.ok(configText().includes(kept), kept);
    assert.equal(configText().match(/^side: personal$/gm)?.length, 1);

    const before = configText();
    const again = start("", dir, ...args);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /^No changes: /);
    assert.equal(configText(), before);
  });

test("a configured side is used without a question", async () => {
  const dir = makeRepo("sided");
  config(ready("side: personal\n"));
  const result = inTerminal("y\n", dir);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Side of this installation/);
  await onboarded(dir, "sided");
  const before = configText();
  assert.equal(cli("", dir).status, 0);
  assert.equal(configText(), before);
});

test("--yes without a side goes on, with the warning", async () => {
  const dir = makeRepo("unsided");
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /No side is declared/);
  assert.doesNotMatch(configText(), /side:/);
});

test("a refused side changes nothing and starts nothing", () => {
  const dir = makeRepo("sideno");
  const all = () => [dir, process.env.CHURN_CONFIG_DIR!, process.env.HOME!].map(snapshot);
  const cases: [text: string, input: string, args: string[], problem: RegExp][] = [
    [ready("side: personal\n"), "", ["--side", "work", "--yes"], /declares the side personal, not work/],
    [ready(), "", ["--side", "home", "--yes"], /--side is work or personal/],
    [ready(), "home\ny\n", [], /"home" is no side/],
    [CONFIG, "", ["--side", "personal", "--yes"], /outside every tree[\s\S]*under `trees:`[\s\S]*- path: /],
    [ready("", false), "", ["--side", "personal", "--yes"], /no pi sign-in[\s\S]*--side 'personal'/],
    [ready("", false), "personal\ny\n", [], /no pi sign-in/],
  ];
  for (const [text, input, args, problem] of cases) {
    config(text);
    const before = all();
    // The cases without a flag answer the question for the side.
    const result = (args.length ? cli : inTerminal)(input, dir, ...args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, problem);
    assert.deepEqual(all(), before);
    assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));
  }
});

test("no order is handed in before the registration is in the config", async () => {
  const dir = makeRepo("inorder");
  config(ready("side: personal\n"));
  // The config cannot be written, so the registration fails.
  const blocker = join(process.env.CHURN_CONFIG_DIR!, "config.yaml.tmp");
  mkdirSync(blocker);
  const failed = cli("", dir, "--yes");
  assert.equal(failed.status, 1, failed.stdout);
  assert.ok(!existsSync(statePaths(process.env, "inorder").db));
  rmSync(blocker, { recursive: true });
  resumed(dir, "inorder", [REGISTER, HAND_IN]);
  await onboarded(dir, "inorder");
});

test("each step is reported until it is done, and nothing is written", async () => {
  const dir = makeRepo("steps");
  const before = snapshot(dir);
  const plan = await passed(dir);
  assert.deepEqual(await todo(dir), [true, true, true, true]);
  assert.equal(plan.orderId, "steps/adapt-the-factory");
  assert.equal(plan.head, run(dir, "rev-parse", "HEAD").trim());
  assert.deepEqual(snapshot(dir), before);
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));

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
  const state = snapshot(process.env.CHURN_STATE_DIR!);
  assert.deepEqual(await todo(dir), [false, false, false, false]);
  assert.deepEqual(snapshot(process.env.CHURN_STATE_DIR!), state);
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
  write(other, ".factory/factory.yaml", "x-churn:\n  id: taken\n");
  const dir = makeRepo("plain");
  config(`${CONFIG}factories: [{ path: '${other}' }]\n`);
  await refused(dir, /already used/, { id: "taken" });
  config("accounts: { a: {}, b: {} }\n");
  await refused(dir, /More than one account/);
  await refused(dir, /not in the user config/, { account: "c" });
  config(`accounts: { a: {}, b: {} }\ntrees: [{ path: '${root}', accounts: [a] }]\n`);
  await refused(dir, /may not run in/, { account: "b" });
  config(CONFIG);
  await refused(makeRepo("untrusted", false), /not trusted/);
});

test("another repository's order is refused by its exact id, or by its slug where the new order goes", async () => {
  const dir = makeRepo("collide");
  addOrder(undefined, "else", "/elsewhere");
  assert.equal((await passed(dir)).handIn, true);
  addOrder("collide", "else", "/elsewhere");
  await refused(dir, /else\/adapt-the-factory of \/elsewhere/);
  // A new database: in the old one the slug is taken, so the order would get a suffix.
  rmSync(statePaths(process.env).db);
  addOrder(undefined, "collide", "/elsewhere");
  await refused(dir, /collide\/adapt-the-factory for another repository/);
});

test("a store that cannot be read or is newer is refused and left as it is", async () => {
  const dir = makeRepo("broken");
  const path = statePaths(process.env).db;
  write(dirname(path), "churn.sqlite", "not a database, but long enough to be read as one ".repeat(20));
  await refused(dir, /cannot be read/);
  rmSync(path);
  const db = openDb(path);
  db.exec("UPDATE schema_version SET version = 100000");
  db.close();
  await refused(dir, /newer than this churn/);
});
