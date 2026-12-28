// The real git in throwaway repositories. The other tools are stubs, and `../env.ts` is left out: it runs the real hc.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { loadUserConfig } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { createOrder, openDb } from "../../src/db.ts";
import { adaptationGoal, renderStarter } from "../../src/onboard-starter.ts";
import { inspect } from "../../src/onboard.ts";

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
const configText = () => readFileSync(join(process.env.CHURN_CONFIG_DIR!, "config.yaml"), "utf8");
const homeDir = (id: string) => join(process.env.CHURN_CONFIG_DIR!, "homes", id);
const trusted: Record<string, { hasTrustDialogAccepted: boolean }> = {};
beforeEach(() => {
  rmSync(process.env.CHURN_STATE_DIR!, { recursive: true, force: true });
  rmSync(join(process.env.CHURN_CONFIG_DIR!, "homes"), { recursive: true, force: true });
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  config(CONFIG);
});
const run = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
const head = (dir: string) => run(dir, "rev-parse", "HEAD").trim();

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
  const { create, commit, register, handIn } = await passed(repo);
  return [create, commit, register, handIn];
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

/** A refusal, which must change nothing in the repository, the config with its homes, or the state. */
async function refused(repo: string, problem: RegExp, options: { id?: string; account?: string; home?: string } = {}) {
  const all = () => [repo, process.env.CHURN_CONFIG_DIR!, process.env.CHURN_STATE_DIR!].map(snapshot);
  const before = all();
  const result = await inspect({ repo, ...options });
  assert.ok(!result.ok, JSON.stringify(result));
  assert.match(result.problem, problem);
  assert.ok(result.next.includes(`churn onboard '${repo}'`), result.next);
  assert.deepEqual(all(), before);
  return result;
}

function addOrder(project: string | undefined, factory: string, repo: string) {
  const db = openDb(statePaths(process.env, project).db);
  createOrder(db, { factory, repo, slug: "adapt-the-factory", title: "t", goal: "g", direct: false, definitionHash: "h" });
  db.close();
}

const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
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

const starterFiles = async (id: string) =>
  renderStarter({ id, account: "personal", owner: "local", name: id, target: "main" });

/** A checkout that was not written to, a home of one approved commit, one registration, and the one order. */
async function onboarded(dir: string, id: string, registered = dir, home = homeDir(id)) {
  assert.equal(run(dir, "rev-list", "--count", "--all").trim(), "1");
  assert.equal(run(dir, "status", "--porcelain"), "");
  assert.equal(run(dir, "ls-files", ".factory"), "");
  assert.ok(!existsSync(join(dir, ".factory")));

  const commit = head(home);
  assert.equal(run(home, "rev-list", "--count", "--all").trim(), "1");
  const files = Object.keys(await starterFiles(id)).sort();
  assert.deepEqual(run(home, "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n"), files);
  assert.equal(run(home, "status", "--porcelain"), "");
  assert.equal(run(home, "rev-parse", `refs/churn/approved/${commit}`).trim(), commit);
  const { factories } = await loadUserConfig(process.env.CHURN_CONFIG_DIR!);
  assert.deepEqual(factories, [{ path: registered, home: { path: home, commit } }]);

  const orderId = `${id}/adapt-the-factory`;
  const goal = await adaptationGoal();
  assert.deepEqual(records(id), {
    orders: [{ order_id: orderId, title: "Adapt the factory to this repository", goal }],
    intake: [{ order_id: orderId, payload: JSON.stringify({ text: goal, direct: false, provenance: "owner_order" }) }],
  });
  const db = new DatabaseSync(statePaths(process.env, id).db, { readOnly: true });
  const patches = db.prepare("SELECT order_id, base_commit FROM home_patches").all().map((row) => ({ ...row }));
  db.close();
  assert.deepEqual(patches, [{ order_id: orderId, base_commit: commit }]);
}

test("--yes onboards a repository once, and writes nothing into it", async () => {
  const dir = makeRepo("full");
  const checkout = snapshot(dir);
  const first = cli("", dir, "--yes");
  assert.equal(first.status, 0, first.stderr);
  assert.ok(first.stdout.includes(`Project home: ${homeDir("full")}\n`), first.stdout);
  assert.match(first.stdout, /Nothing is pushed\.[\s\S]*full\/adapt-the-factory\nWatch it with `churn roster --json`/);
  const approval = `review and approve its patch with \`churn home approve '${dir}'\``;
  assert.ok(first.stdout.indexOf(approval) > first.stdout.indexOf("full/adapt-the-factory\n"), first.stdout);
  assert.deepEqual(snapshot(dir), checkout);
  await onboarded(dir, "full");
  const stable = () => [snapshot(process.env.CHURN_CONFIG_DIR!), records("full")];
  const before = stable();

  const again = cli("", dir);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^No changes: full\/adapt-the-factory\n/);
  assert.deepEqual(stable(), before);
});

test("the approval command quotes a path with a space and an apostrophe", () => {
  const dir = makeRepo("the owner's repo");
  const result = cli("", dir, "--id", "quoted", "--yes");
  assert.equal(result.status, 0, result.stderr);
  const command = `churn home approve '${dir.replace("'", `'\\''`)}'`;
  assert.ok(result.stdout.includes(`\`${command}\``), result.stdout);
});

test("--home puts the home where it is told", async () => {
  const dir = makeRepo("chosen");
  const home = join(root, "chosen-home");
  const result = cli("", dir, "--home", home, "--yes");
  assert.equal(result.status, 0, result.stderr);
  await onboarded(dir, "chosen", dir, home);
});

test("changes in the checkout neither stop the onboarding nor are touched", () => {
  const dir = makeRepo("busy");
  write(dir, "new.txt", "new\n");
  write(dir, "staged.txt", "staged\n");
  run(dir, "add", "staged.txt");
  const checkout = snapshot(dir);
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(snapshot(dir), checkout);
});

const CREATE = "create the project home with the starter";
const COMMIT = "commit the starter in the project home";
const REGISTER = "register the factory with its project home";
const HAND_IN = 'hand in the order "Adapt the factory to this repository"';
const effects = (stdout: string) => stdout.split("\n").filter((line) => line.startsWith("  - ")).map((line) => line.slice(4));

type Step = "empty" | "written" | "initialized" | "staged" | "committed";

/** Leaves the home as a run that was stopped after this step would. */
async function starter(dir: string, id: string, step: Step) {
  const home = homeDir(id);
  mkdirSync(home, { recursive: true });
  if (step === "empty") return home;
  writeAll(home, (await passed(dir)).files);
  if (step === "written") return home;
  execFileSync("git", ["init", "-q", "-b", "main", home]);
  if (step !== "initialized") run(home, "add", ".factory");
  if (step === "committed") run(home, "commit", "-q", "-m", "starter");
  return home;
}

/** Runs again and expects only `missing` to be done. */
function resumed(dir: string, id: string, missing: string[]) {
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(effects(result.stdout), missing);
  assert.ok(result.stdout.includes(`\n${id}/adapt-the-factory\n`), result.stdout);
}

for (const [step, id, missing] of [
  ["empty", "hollow", [CREATE, COMMIT]],
  ["written", "loose", [COMMIT]],
  ["initialized", "bare", [COMMIT]],
  ["staged", "staged", [COMMIT]],
  ["committed", "kept", []],
] as const)
  test(`a run stopped with the home ${step} is resumed`, async () => {
    const dir = makeRepo(id);
    await starter(dir, id, step);
    resumed(dir, id, [...missing, REGISTER, HAND_IN]);
    await onboarded(dir, id);
  });

test("a run stopped after the registration only hands in the order", async () => {
  const dir = makeRepo("listed");
  const home = await starter(dir, "listed", "committed");
  // The registration makes this ref before it writes the config.
  run(home, "update-ref", `refs/churn/approved/${head(home)}`, "HEAD");
  config(`${CONFIG}factories: [{ path: '${dir}', home: { path: '${home}', commit: '${head(home)}' } }]\n`);
  const before = configText();
  resumed(dir, "listed", [HAND_IN]);
  assert.equal(configText(), before);
  await onboarded(dir, "listed");
});

test("an entry without a home gets one, and keeps its path", async () => {
  const dir = makeRepo("linked");
  const alias = join(root, "linked-alias");
  symlinkSync(dir, alias);
  config(`${CONFIG}factories: [{ path: '${alias}' }]\n`);
  resumed(dir, "linked", [CREATE, COMMIT, REGISTER, HAND_IN]);
  await onboarded(dir, "linked", alias);
});

test("an order that exists only has the registration done", async () => {
  const dir = makeRepo("ordered");
  await starter(dir, "ordered", "committed");
  addOrder("ordered", "ordered", dir);
  const before = records("ordered");
  resumed(dir, "ordered", [REGISTER]);
  assert.deepEqual(records("ordered"), before);
});

// The records are made here, so that no process that an onboarding started is writing beside these runs.
test("a complete onboarding changes no file", async () => {
  const dir = makeRepo("complete");
  const home = await starter(dir, "complete", "committed");
  config(`${CONFIG}factories: [{ path: '${dir}', home: { path: '${home}', commit: '${head(home)}' } }]\n`);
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
  const before = configText();
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, problem);
  assert.equal(configText(), before);
}

/** A global Git config, whose hooks and signing the commit of the home runs under. */
function globalConfig(text: string) {
  write(root, "gitconfig", text);
  process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");
}

function preCommit(body: string) {
  const hooks = join(root, "hooks");
  mkdirSync(hooks, { recursive: true });
  script(join(hooks, "pre-commit"), body);
  globalConfig(`[core]\n\thooksPath = ${hooks}\n`);
}

test("a failing pre-commit hook stops the onboarding, and runs again once repaired", async () => {
  const dir = makeRepo("hooked");
  preCommit("echo hook-says-no >&2\nexit 1");
  stopped(dir, /could not commit the starter:\n[\s\S]*hook-says-no[\s\S]*then run `churn onboard/);
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));

  const marker = join(root, "hook-ran");
  preCommit(`echo ran >> '${marker}'`);
  resumed(dir, "hooked", [COMMIT, REGISTER, HAND_IN]);
  assert.equal(readFileSync(marker, "utf8"), "ran\n");
  await onboarded(dir, "hooked");
});

test("a hook that adds to the commit is reported, and the home is refused from then on", async () => {
  const dir = makeRepo("dirtied");
  preCommit("echo extra > extra.txt\ngit add extra.txt");
  stopped(dir, /did not leave exactly the starter[\s\S]*extra\.txt/);
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));
  await refused(dir, /extra\.txt is not a file of the starter/);
});

test("signing that fails stops the commit", () => {
  const dir = makeRepo("unsigned");
  const signer = join(root, "no-signer");
  script(signer, "echo no-signing-key >&2\nexit 1");
  globalConfig(`[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = ${signer}\n`);
  stopped(dir, /could not commit the starter:\n[\s\S]*failed to sign the data/);
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));
});

test("a definition that does not load is reported and not registered", () => {
  const dir = makeRepo("unloaded");
  process.env.SFOB_BRANCH = "other";
  try {
    stopped(dir, /error: \.factory\/factory\.yaml\/x-churn\/merge\/target: .*"other"[\s\S]*does not load/);
  } finally {
    delete process.env.SFOB_BRANCH;
  }
  assert.ok(!existsSync(statePaths(process.env, "unloaded").db));
});

test("onboarding leaves the refs of origin as they are", () => {
  const dir = makeRepo("pushed");
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  run(dir, "remote", "add", "origin", origin);
  run(dir, "push", "-q", "origin", "main");
  run(dir, "remote", "set-head", "origin", "main");
  const refs = run(origin, "for-each-ref");
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(run(origin, "for-each-ref"), refs);
});

test("y at the question onboards, and piped input is not asked for a side", async () => {
  const dir = makeRepo("asked");
  const result = cli("y\n", dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/Proceed\? \[y\/N\]/g)?.length, 1);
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
const ready = (first = "", signIn = true) =>
  `${first}accounts: { personal: {${signIn ? ` piSignInDir: '${SIGN_IN}' ` : ""}} }\n` +
  `trees: [{ path: '${root}', accounts: [personal] }]\n`;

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

test("--yes without a side goes on, with the warning", () => {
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
  const all = () => [dir, process.env.CHURN_CONFIG_DIR!].map(snapshot);
  const before = all();
  const plan = await passed(dir);
  assert.deepEqual(await todo(dir), [true, true, true, true]);
  assert.equal(plan.orderId, "steps/adapt-the-factory");
  assert.equal(plan.inputs.home, homeDir("steps"));
  assert.deepEqual(all(), before);
  assert.ok(!existsSync(process.env.CHURN_STATE_DIR!));

  const home = await starter(dir, "steps", "written");
  assert.deepEqual(await todo(dir), [false, true, true, true]);
  execFileSync("git", ["init", "-q", "-b", "main", home]);
  run(home, "add", ".factory");
  assert.deepEqual(await todo(dir), [false, true, true, true]);
  run(home, "commit", "-q", "-m", "starter");
  assert.deepEqual(await todo(dir), [false, false, true, true]);

  const alias = join(root, "steps-alias");
  symlinkSync(dir, alias);
  config(`${CONFIG}factories: [{ path: '${alias}', home: { path: '${home}', commit: '${head(home)}' } }]\n`);
  addOrder("steps", "steps", dir);
  const state = snapshot(process.env.CHURN_STATE_DIR!);
  assert.deepEqual(await todo(dir), [false, false, false, false]);
  assert.deepEqual(snapshot(process.env.CHURN_STATE_DIR!), state);
});

test("an unregistered home that is not exactly the starter is refused by name", async () => {
  const dir = makeRepo("differs");
  const { files } = await passed(dir);
  const home = homeDir("differs");
  const file = ".factory/factory.yaml";
  const path = join(home, file);
  const cases: [RegExp, () => unknown][] = [
    [/new\.txt is not a file of the starter/, () => write(home, "new.txt", "new\n")],
    [/factory\.yaml differs/, () => write(home, file, "other\n")],
    [/factory\.yaml is missing/, () => rmSync(path)],
    [/factory\.yaml is a symbolic link/, () => (rmSync(path), symlinkSync(join(root, "nowhere"), path))],
    [/extra\.md is not a file of the starter/, () => write(home, ".factory/extra.md", "extra\n")],
    [/empty is an empty folder/, () => mkdirSync(join(home, ".factory/empty"))],
    [/is not a folder/, () => (rmSync(home, { recursive: true }), writeFileSync(home, "x"))],
    [
      /more commits than the one of the starter/,
      () => {
        execFileSync("git", ["init", "-q", "-b", "main", home]);
        run(home, "add", ".");
        run(home, "commit", "-q", "-m", "starter");
        run(home, "commit", "-q", "--allow-empty", "-m", "another");
      },
    ],
    [
      /the commit does not hold .*factory\.yaml as the starter has it/,
      () => {
        execFileSync("git", ["init", "-q", "-b", "main", home]);
        write(home, file, "other\n");
        run(home, "add", ".");
        run(home, "commit", "-q", "-m", "starter");
        write(home, file, files[file]!);
      },
    ],
  ];
  for (const [problem, change] of cases) {
    rmSync(home, { recursive: true, force: true });
    writeAll(home, files);
    change();
    await refused(dir, problem);
  }
});

test("a factory in the checkout is pointed to the migration", async () => {
  const dir = makeRepo("legacy");
  write(dir, ".factory/factory.yaml", "x-churn:\n  id: legacy\n");
  const before = snapshot(dir);
  const result = cli("", dir, "--yes");
  assert.equal(result.status, 1, result.stdout);
  assert.ok(result.stderr.includes(`churn home migrate '${dir}'`), result.stderr);
  assert.deepEqual(snapshot(dir), before);
  assert.ok(!existsSync(homeDir("legacy")));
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
  const inside = join(dir, "home");
  const { next } = await refused(dir, /lie inside one another/, { home: inside });
  assert.ok(next.includes("--home <path>"), next);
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
