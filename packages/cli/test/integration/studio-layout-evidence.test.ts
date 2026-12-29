// The color rule of `herdr-app/test/check-layout.mjs`, run as a child process in temporary repositories. It reads no
// evidence.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../../herdr-app/test/check-layout.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "churn-layout-"));
after(() => rmSync(root, { recursive: true, force: true }));

const { CHURN_EVIDENCE: _, CHURN_PLAN: __, ...inherited } = process.env;
const env = { ...inherited, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const view = "herdr-app/mods/studio/view.js";

let repos = 0;

/** A repository on a branch off `main`. */
function setup() {
  const repo = join(root, `${++repos}`);
  mkdirSync(repo);
  const write = (file: string, content: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], {
      encoding: "utf8", env, stdio: "pipe",
    });
  const commit = () => {
    git("add", ".");
    git("commit", "-q", "-m", "files");
  };
  write(view, 'const old = "#123456";\n');
  git("init", "-q", "-b", "main");
  commit();
  git("checkout", "-q", "-b", "work");
  const run = (args: string[] = [], extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, [script, ...args], { cwd: repo, env: { ...env, ...extra }, encoding: "utf8" });
  return { repo, write, git, commit, run };
}

test("a new raw color fails, and an old one passes", () => {
  const { write, commit, run } = setup();
  const passed = () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /The layout check passed\./);
  };
  const failed = (part: string) => {
    const result = run();
    assert.equal(result.status, 1, result.stdout);
    assert.ok(result.stderr.includes(part), `${part} in:\n${result.stderr}`);
  };
  write(view, 'const old = "#123456";\nconst none = "#00000000";\n');
  write("herdr-app/mods/studio/view.test.js", 'const made = "#ffffff";\n');
  passed();
  write(view, 'const old = "#123456";\nconst added = "#abcdef";\n');
  failed(`${view}:2: raw color #abcdef`);
  commit();
  failed(`${view}:2: raw color #abcdef`);
  write(view, 'const old = "#123456";\n');
  commit();
  passed();
  write("herdr-app/mods/studio/new.js", "\n\nconst untracked = '#fff';\n");
  failed("herdr-app/mods/studio/new.js:3: raw color #fff");
});

test("a copy with no main branch passes, and a new raw color in it still fails", () => {
  const { write, git, run } = setup();
  git("checkout", "-q", "--detach");
  git("branch", "-q", "-D", "main", "work");
  const passed = run();
  assert.equal(passed.status, 0, passed.stderr);
  write(view, 'const old = "#123456";\nconst added = "#abcdef";\n');
  const failed = run();
  assert.equal(failed.status, 1, failed.stdout);
  assert.ok(failed.stderr.includes(`${view}:2: raw color #abcdef`), failed.stderr);
});

test("evidence variables change nothing", () => {
  const { repo, write, run } = setup();
  const missing = { CHURN_EVIDENCE: join(repo, "no-evidence"), CHURN_PLAN: join(repo, "no-plan.md") };
  const passed = run([], missing);
  assert.equal(passed.status, 0, passed.stderr);
  write(view, 'const old = "#123456";\nconst added = "#abcdef";\n');
  const failed = run([], missing);
  assert.equal(failed.status, 1, failed.stdout);
  assert.equal(failed.stderr, `${view}:2: raw color #abcdef; take it from theme()\n`);
});

test("an argument is refused", () => {
  const { run } = setup();
  for (const args of [["anything"], ["two", "words"]]) {
    const result = run(args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /takes no argument/);
  }
});
