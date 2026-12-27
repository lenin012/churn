// The real git in throwaway repositories. The other tools are stubs, and `./env.ts` is left out: it runs the real hc.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { onboardPreflight } from "../src/onboard-preflight.ts";

const inherited = { ...process.env };
const git = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "sfo-")));
const bin = join(root, "bin");

for (const name of Object.keys(process.env)) if (/^(HC_|SF_|XDG_|GIT_|CLAUDE|ANTHROPIC_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  HOME: join(root, "home"),
  SF_STATE_DIR: join(root, "state"),
  SF_CONFIG_DIR: join(root, "config"),
  HC_SESSION: "sfo-test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  PATH: bin,
});

after(() => {
  for (const name of Object.keys(process.env)) if (!(name in inherited)) delete process.env[name];
  Object.assign(process.env, inherited);
  rmSync(root, { recursive: true, force: true });
});

function stub(tool: string, body = `echo "$@" >> '${join(root, `${tool}.log`)}'\necho 1.0.0`) {
  writeFileSync(join(bin, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

mkdirSync(bin);
mkdirSync(process.env.HOME!);
stub("git", `exec '${git}' "$@"`);
for (const tool of ["claude", "pi", "hc", "wt"]) stub(tool);

function run(dir: string, ...args: string[]) {
  return execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
}

function init(name: string, ...args: string[]) {
  const dir = join(root, name);
  execFileSync("git", ["init", "-q", "-b", "main", ...args, dir]);
  return dir;
}

function write(dir: string, file: string, text: string) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function makeRepo(name: string) {
  const dir = init(name);
  for (const file of ["staged.txt", "modified.txt", "both.txt"]) write(dir, file, "first\n");
  run(dir, "add", ".");
  run(dir, "commit", "-q", "-m", "first");
  return dir;
}

async function refused(options: Parameters<typeof onboardPreflight>[0]) {
  const result = await onboardPreflight(options);
  assert.ok(!result.ok);
  return result;
}

const clean = makeRepo("clean");

test("a clean checkout passes, and each tool is asked for its version", async () => {
  assert.deepEqual(await onboardPreflight({ repo: clean }), {
    ok: true,
    inputs: { repo: clean, folder: "clean", staged: [], dirty: [] },
  });
  for (const tool of ["claude", "pi", "hc", "wt"]) assert.match(readFileSync(join(root, `${tool}.log`), "utf8"), /^--version$/m);
});

test("a subfolder and a linked worktree lead to the main checkout", async () => {
  const main = makeRepo("main");
  mkdirSync(join(main, "sub"));
  const linked = join(root, "linked");
  run(main, "worktree", "add", "-q", "-b", "other", linked);
  for (const repo of [join(main, "sub"), linked]) {
    const result = await onboardPreflight({ repo });
    assert.ok(result.ok);
    assert.equal(result.inputs.repo, main);
    assert.equal(result.inputs.folder, "main");
  }
});

test("staged and dirty paths are reported, sorted, and the index is left alone", async () => {
  const dir = makeRepo("changed");
  write(dir, "staged.txt", "second\n");
  write(dir, "both.txt", "second\n");
  run(dir, "add", "staged.txt", "both.txt");
  write(dir, "both.txt", "third\n");
  write(dir, "modified.txt", "second\n");
  write(dir, "new/nested.txt", "new\n");
  write(dir, "with space.txt", "new\n");
  const index = readFileSync(join(dir, ".git/index"));

  const result = await onboardPreflight({ repo: dir });
  assert.ok(result.ok);
  assert.deepEqual(result.inputs.staged, ["both.txt", "staged.txt"]);
  assert.deepEqual(result.inputs.dirty, ["both.txt", "modified.txt", "new/nested.txt", "with space.txt"]);
  assert.deepEqual(readFileSync(join(dir, ".git/index")), index);
});

test("a folder that is no repository is refused, and the retry keeps the options", async () => {
  const dir = join(root, "it's plain");
  mkdirSync(dir);
  const { problem, next } = await refused({ repo: dir, id: "demo", account: "personal" });
  assert.match(problem, /not a git repository/);
  assert.ok(next.includes(`sf onboard '${root}/it'\\''s plain' --id 'demo' --account 'personal'`), next);
});

test("a bare repository is refused", async () => {
  const { problem, next } = await refused({ repo: init("bare.git", "--bare") });
  assert.match(problem, /bare repository/);
  assert.ok(next.includes(`sf onboard '${root}/bare-checkout'`), next);
});

test("a repository with no commit is refused", async () => {
  const dir = init("unborn");
  const { problem, next } = await refused({ repo: dir });
  assert.match(problem, /no commit/);
  assert.ok(next.includes(`git -C '${dir}' commit --allow-empty -m 'chore: first commit'`), next);
});

test("every missing tool is reported at once, in order", async () => {
  for (const tool of ["claude", "wt"]) renameSync(join(bin, tool), join(root, tool));
  try {
    const { problem, next } = await refused({ repo: clean });
    assert.equal(problem, "claude is not on your PATH\nwt is not on your PATH");
    assert.equal(
      next,
      `Run \`npm install -g @anthropic-ai/claude-code\`\nRun \`brew install worktrunk\`\nThen run \`sf onboard '${clean}'\``,
    );
  } finally {
    for (const tool of ["claude", "wt"]) renameSync(join(root, tool), join(bin, tool));
  }
});

test("a tool that fails is reported with what it said", async () => {
  stub("pi", "echo broken >&2\nexit 3");
  try {
    const { problem, next } = await refused({ repo: clean });
    assert.equal(problem, "`pi --version` exited with code 3: broken");
    assert.match(next, /Run `pi --version`/);
  } finally {
    stub("pi");
  }
});

test("a tool that hangs is stopped at the limit", async () => {
  stub("hc", "exec /bin/sleep 30");
  try {
    const { problem, next } = await refused({ repo: clean, limitMs: 1000 });
    assert.equal(problem, "`hc --version` did not finish in 1 s");
    assert.match(next, /Run `hc --version`/);
  } finally {
    stub("hc");
  }
});
