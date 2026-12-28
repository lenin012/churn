// `scripts/test-layers.mjs` runs the tests of one layer, and finds those that are in none.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../../../../", import.meta.url));
const script = join(source, "scripts/test-layers.mjs");
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-layers-")));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo");
const runsFile = join(root, "runs");
// Built from nothing: an inherited NODE_TEST_CONTEXT, npm_* or TURBO_* value would change the nested run.
const env = {
  PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
  HOME: join(root, "home"),
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
  HC_SESSION: "churn-layers-test",
  RUNS: runsFile,
  npm_config_update_notifier: "false",
};

function write(path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

/** A test that records its file, and fails when `FIXTURE_FAIL` names that. */
const record = (id: string) => [
  'import { appendFileSync } from "node:fs";',
  'import { test } from "node:test";',
  `const id: string = ${JSON.stringify(id)};`,
  'test(id, () => { appendFileSync(process.env.RUNS!, id + "\\n"); if (process.env.FIXTURE_FAIL === id) throw new Error(id); });',
  "",
].join("\n");

const odd = "packages/alpha/test/unit/deep/a b $HOME.test.ts";
const unit = [odd, "packages/alpha/test/unit/one.test.ts", "packages/beta/test/unit/two.test.ts"];
const integration = ["packages/alpha/test/integration/slow.test.ts", "packages/beta/test/integration/slow.test.ts"];
const all = [...unit, ...integration];

mkdirSync(env.HOME);
mkdirSync(repo);
for (const file of ["package.json", "turbo.json", ".gitignore"]) copyFileSync(join(source, file), join(repo, file));
const lock = JSON.parse(readFileSync(join(source, "package-lock.json"), "utf8"));
for (const [key, entry] of Object.entries<{ link?: boolean }>(lock.packages)) {
  if (key.startsWith("packages/") || entry.link) delete lock.packages[key];
}
for (const name of ["alpha", "beta"]) {
  const manifest = { name: `@churn/${name}`, version: "0.0.0" };
  lock.packages[`packages/${name}`] = manifest;
  lock.packages[`node_modules/@churn/${name}`] = { resolved: `packages/${name}`, link: true };
  const scripts = { test: 'node --import tsx --test "test/**/*.test.ts"' };
  write(`packages/${name}/package.json`, JSON.stringify({ ...manifest, type: "module", scripts }));
}
for (const path of all) write(path, record(path));
write("package-lock.json", JSON.stringify(lock, null, 2));

// The pinned executables, with no install.
mkdirSync(join(repo, "node_modules/.bin"), { recursive: true });
for (const dir of ["turbo", "@turbo", "tsx"]) symlinkSync(join(source, "node_modules", dir), join(repo, "node_modules", dir));
symlinkSync("../turbo/bin/turbo", join(repo, "node_modules/.bin/turbo"));

for (const args of [
  ["init", "-q"],
  ["add", "-A"],
  ["-c", "user.name=churn", "-c", "user.email=churn@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"],
]) {
  const git = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr);
}

function spawned(command: string, args: string[], extra: Record<string, string> = {}) {
  rmSync(runsFile, { force: true });
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: repo, env: { ...env, ...extra }, encoding: "utf8", timeout: 120_000,
  });
  let written = "";
  try {
    written = readFileSync(runsFile, "utf8");
  } catch {}
  return { status, stdout, stderr, output: `${stdout}${stderr}`, runs: written.split("\n").filter(Boolean) };
}

const layers = (args: string[], extra?: Record<string, string>) => spawned(process.execPath, [script, ...args], extra);
const packagesOf = (runs: string[]) => runs.map((path) => path.split("/")[1]);

test("only the chosen layer runs, one package after another in name order", () => {
  for (const [layer, files] of [["unit", unit], ["integration", integration]] as const) {
    const { status, output, runs } = layers(["run", layer]);
    assert.equal(status, 0, output);
    assert.deepEqual(packagesOf(runs), packagesOf(files));
    assert.deepEqual(runs.sort(), [...files].sort());
  }
});

test("an empty layer passes and says so", () => {
  const { status, stdout, runs } = layers(["run", "rules"]);
  assert.equal(status, 0);
  assert.match(stdout, /no rules test/);
  assert.deepEqual(runs, []);
});

test("a failed package does not stop the next one, and the exit is 1", () => {
  const { status, output, runs } = layers(["run", "unit"], { FIXTURE_FAIL: unit[1]! });
  assert.equal(status, 1, output);
  assert.deepEqual(runs.sort(), [...unit].sort());
});

test("files takes paths from the root and stops at the first failing package", () => {
  const passed = layers(["files", "unit", unit[2]!, odd]);
  assert.equal(passed.status, 0, passed.output);
  assert.deepEqual(passed.runs, [odd, unit[2]]);

  const failed = layers(["files", "unit", unit[2]!, odd], { FIXTURE_FAIL: odd });
  assert.equal(failed.status, 1, failed.output);
  assert.deepEqual(failed.runs, [odd]);

  for (const path of [integration[0]!, "packages/alpha/test/unit/../integration/slow.test.ts", "scripts/x.test.ts"]) {
    const refused = layers(["files", "unit", unit[2]!, path]);
    assert.equal(refused.status, 1, path);
    assert.match(refused.stderr, /not unit tests/);
    assert.deepEqual(refused.runs, []);
  }
});

test("npm test still runs the tests of every layer", () => {
  const { status, output, runs } = spawned("npm", ["test"]);
  assert.equal(status, 0, output);
  assert.deepEqual(runs.sort(), [...all].sort());
});

test("placement names each misplaced test, and none of a dependency", () => {
  const passed = layers(["placement"]);
  assert.equal(passed.status, 0, passed.output);

  const misplaced = [
    "packages/alpha/src/beside.test.mjs",
    "packages/alpha/test/flat.test.ts",
    "packages/beta/test/unit/script.test.js",
    "packages/beta/test/other/layer.test.tsx",
  ];
  for (const path of [...misplaced, "packages/alpha/node_modules/dependency/x.test.js"]) write(path, "");
  const { status, stderr } = layers(["placement"]);
  assert.equal(status, 1);
  for (const path of misplaced) assert.ok(stderr.includes(`${path}\n`), stderr);
  assert.doesNotMatch(stderr, /node_modules|slow\.test|one\.test/);
});
