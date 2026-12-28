import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { excerpt } from "../../src/check-log.ts";

const source = fileURLToPath(new URL("../../../../", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-turbo-")));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo");
const runsFile = join(root, "runs.jsonl");
const logFile = join(root, "test.log");
const throwaway = {
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
  HC_SESSION: "churn-turbo-test",
};
// Built from nothing: an inherited NODE_TEST_CONTEXT, npm_* or TURBO_* value would change the nested run.
const env = {
  PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
  HOME: join(root, "home"),
  ...throwaway,
  RUNS: runsFile,
  npm_config_update_notifier: "false",
};
const tests = { alpha: ["alpha one"], beta: ["beta one", "beta two"] };
const names = ["@churn/alpha", "@churn/beta"];

function write(path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

mkdirSync(env.HOME);
mkdirSync(repo);
for (const file of ["package.json", "turbo.json", ".gitignore"]) copyFileSync(join(source, file), join(repo, file));

const lock = JSON.parse(readFileSync(join(source, "package-lock.json"), "utf8"));
for (const [key, entry] of Object.entries<{ link?: boolean }>(lock.packages)) {
  if (key.startsWith("packages/") || entry.link) delete lock.packages[key];
}
for (const [name, titles] of Object.entries(tests)) {
  const manifest = { name: `@churn/${name}`, version: "0.0.0" };
  lock.packages[`packages/${name}`] = manifest;
  lock.packages[`node_modules/@churn/${name}`] = { resolved: `packages/${name}`, link: true };
  write(`packages/${name}/package.json`, JSON.stringify({ ...manifest, scripts: { test: 'node --test "test/**/*.test.mjs"' } }));
  const cases = titles.map((title) =>
    title === "alpha one"
      ? `test("${title}", () => { if (process.env.FIXTURE_FAIL) throw new Error("fixture failure"); });`
      : `test("${title}", () => {});`,
  );
  write(`packages/${name}/test/${name}.test.mjs`, [
    'import { appendFileSync } from "node:fs";',
    'import { test } from "node:test";',
    "const { CHURN_STATE_DIR, CHURN_CONFIG_DIR, HC_SESSION } = process.env;",
    `appendFileSync(process.env.RUNS, JSON.stringify({ name: "@churn/${name}", CHURN_STATE_DIR, CHURN_CONFIG_DIR, HC_SESSION }) + "\\n");`,
    ...cases,
    "",
  ].join("\n"));
}
write("package-lock.json", JSON.stringify(lock, null, 2));

// The pinned executable, with no install.
mkdirSync(join(repo, "node_modules/.bin"), { recursive: true });
for (const dir of ["turbo", "@turbo"]) symlinkSync(join(source, "node_modules", dir), join(repo, "node_modules", dir));
symlinkSync("../turbo/bin/turbo", join(repo, "node_modules/.bin/turbo"));

function git(...args: string[]): string {
  const run = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}
git("init", "-q");
git("add", "-A");
git("-c", "user.name=churn", "-c", "user.email=churn@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");

function runTests(extra: Record<string, string> = {}) {
  rmSync(runsFile, { force: true });
  const fd = openSync(logFile, "w");
  const { status } = spawnSync("npm", ["test"], { cwd: repo, env: { ...env, ...extra }, stdio: ["ignore", fd, fd], timeout: 120_000 });
  closeSync(fd);
  const log = readFileSync(logFile, "utf8");
  // A run that executed nothing leaves no file; the assertion on the names then shows it.
  let written = "";
  try {
    written = readFileSync(runsFile, "utf8");
  } catch {}
  const runs: ({ name: string } & typeof throwaway)[] = written.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { status, logFile, log, runs };
}

// The header and count patterns are those of spikes/churn-tests/merge-timings.mjs and spikes/task-cache/replay.mjs.
function sections(log: string): { name: string; lines: string[] }[] {
  const found: { name: string; lines: string[] }[] = [];
  for (const line of log.split("\n")) {
    const header = line.match(/^> (@churn\/[\w-]+)@\S+ test$/);
    if (header) found.push({ name: header[1]!, lines: [] });
    else found.at(-1)?.lines.push(line);
  }
  return found;
}

test("two unchanged runs of the root test script both execute every package", () => {
  for (const { status, log, runs } of [runTests(), runTests()]) {
    assert.equal(status, 0, log);
    assert.deepEqual(runs.sort((a, b) => a.name.localeCompare(b.name)), names.map((name) => ({ name, ...throwaway })), log);
    const found = sections(log);
    assert.deepEqual(found.map((section) => section.name).sort(), names, log);
    for (const { name, lines } of found) {
      const expected = tests[name.slice("@churn/".length) as keyof typeof tests];
      const counts = lines.flatMap((line) => {
        const count = line.match(/^ℹ (tests|fail|cancelled|duration_ms) (\d+(?:\.\d+)?)$/);
        return count ? [[count[1]!, Number(count[2])] as const] : [];
      });
      assert.deepEqual(counts.map(([key]) => key).sort(), ["cancelled", "duration_ms", "fail", "tests"], log);
      assert.equal(Object.fromEntries(counts).tests, expected.length, log);
      // Only the marks: Turborepo's line about the next package comes before that package's header.
      const passed = lines.flatMap((line) => line.match(/^\s*✔ (.+?) \(/)?.[1] ?? []);
      assert.deepEqual(passed.sort(), expected, log);
    }
  }
  assert.equal(git("status", "--porcelain"), "");
});

test("a failure is visible and does not stop the other package", () => {
  const { status, logFile, log, runs } = runTests({ FIXTURE_FAIL: "1" });
  assert.notEqual(status, 0, log);
  assert.deepEqual(runs.map((run) => run.name).sort(), names, log);
  // A tail of one line makes the reader find the cue itself, whichever package ran last.
  const shown = excerpt(logFile, 1);
  assert.match(shown, /✖ failing tests:/);
  assert.match(shown, /alpha one/);
});
