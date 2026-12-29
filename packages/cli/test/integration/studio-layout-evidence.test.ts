// `herdr-app/test/check-layout.mjs`, run as a child process in temporary repositories.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../../herdr-app/test/check-layout.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "churn-layout-"));
after(() => rmSync(root, { recursive: true, force: true }));

const { CHURN_EVIDENCE: _, CHURN_PLAN: __, ...inherited } = process.env;
const env = { ...inherited, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const png = (body: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(body)]);
const view = "herdr-app/mods/studio/view.js";
const mapping = (lines: string[]) => `The plan.\n\n\`\`\`screens\n${lines.join("\n")}\n\`\`\`\n`;
const planned = ["home = mockups/01 Home.png", "list = mockups/02 List.png"];

let repos = 0;

/** A repository on a branch off `main`, a plan beside it, and recorded evidence for both screens. */
function setup({ record = true } = {}) {
  const dir = join(root, `${++repos}`);
  const repo = join(dir, "repo");
  const evidence = join(dir, "evidence");
  const plan = join(dir, "plan.md");
  mkdirSync(evidence, { recursive: true });
  const write = (file: string, content: string | Buffer, base = repo) => {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    writeFileSync(join(base, file), content);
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
  write("mockups/01 Home.png", png("home mockup"));
  write("mockups/02 List.png", png("list mockup"));
  git("init", "-q", "-b", "main");
  commit();
  git("checkout", "-q", "-b", "work");
  write("plan.md", mapping(planned), dir);
  for (const name of ["home", "list"]) write(`${name}.png`, png(`${name} shot`), evidence);
  const run = (args: string[] = [], extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, [script, ...args], { cwd: repo, env: { ...env, ...extra }, encoding: "utf8" });
  if (record) {
    const recorded = run(["record", plan, evidence]);
    assert.equal(recorded.status, 0, recorded.stderr);
  }
  const check = () => run([], { CHURN_EVIDENCE: evidence, CHURN_PLAN: plan });
  const fails = (...parts: string[]) => {
    const result = check();
    assert.equal(result.status, 1, result.stdout);
    for (const part of parts) assert.ok(result.stderr.includes(part), `${part} in:\n${result.stderr}`);
  };
  return { dir, repo, evidence, plan, write, git, commit, run, check, fails };
}

test("the mapping is read from a plan, also from an attempt's result", () => {
  const { dir, plan, run, write } = setup({ record: false });
  write("attempt-result.json", JSON.stringify({ summary: mapping(planned) }), dir);
  for (const source of [plan, join(dir, "attempt-result.json")]) {
    const result = run(["screens", source]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${planned.join("\n")}\n`);
  }
  for (const [text, problem] of [
    ["No block.", /no screens block/],
    [mapping(planned) + mapping(planned), /more than one screens block/],
    [mapping([planned[0]!, planned[0]!]), /screen home is mapped twice/],
    [mapping(["home = mockups/none.png"]), /mockups\/none\.png does not exist/],
  ] as const) {
    write("plan.md", text, dir);
    const result = run(["screens", plan]);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, problem);
  }
});

test("valid evidence passes, and is recorded with what it was made from", () => {
  const { evidence, check, git } = setup();
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(readFileSync(join(evidence, "manifest.json"), "utf8"));
  assert.equal(manifest.source, git("rev-parse", "HEAD:herdr-app").trim());
  assert.deepEqual(manifest.items.map((item: any) => [item.name, item.file, item.reference]), [
    ["home", "home.png", "mockups/01 Home.png"],
    ["list", "list.png", "mockups/02 List.png"],
  ]);
});

test("record refuses a screenshot that is missing, empty or no PNG", () => {
  const { evidence, plan, run, write } = setup({ record: false });
  for (const [content, problem] of [["", /is empty/], ["text", /is not a PNG/], [undefined, /is missing/]] as const) {
    rmSync(join(evidence, "list.png"), { force: true });
    if (content !== undefined) write("list.png", content, evidence);
    const result = run(["record", plan, evidence]);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /screen list: /);
    assert.match(result.stderr, problem);
  }
});

test("a missing manifest, or no plan, fails", () => {
  const { evidence, run, fails } = setup({ record: false });
  fails("no manifest", "manifest.json");
  const result = run([], { CHURN_EVIDENCE: evidence });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /CHURN_PLAN/);
});

test("a missing, empty, false or edited screenshot fails, and is named", () => {
  const { evidence, write, fails } = setup();
  rmSync(join(evidence, "list.png"));
  fails("screen list", "is missing");
  for (const [content, problem] of [["", "is empty"], ["text", "is not a PNG"], [png("edited"), "has changed"]] as const) {
    write("list.png", content, evidence);
    fails("screen list", problem);
  }
});

test("an edited mockup, another mapping, and an extra or absent screen fail", () => {
  const { dir, write, fails } = setup();
  write("mockups/01 Home.png", png("edited"));
  fails("screen home", "the mockup mockups/01 Home.png has changed");
  write("mockups/01 Home.png", png("home mockup"));

  write("plan.md", mapping(["home = mockups/02 List.png", planned[1]!]), dir);
  fails("screen home is mismatched");
  write("plan.md", mapping([planned[0]!]), dir);
  fails("screen list is not in the plan");
  write("plan.md", mapping([...planned, "more = mockups/01 Home.png"]), dir);
  fails("screen more is missing");
});

test("a changed herdr-app tree makes the screens stale", () => {
  const { write, commit, fails } = setup();
  write(view, 'const old = "#123456";\nconst more = 1;\n');
  commit();
  fails("screen home is stale", "screen list is stale");
});

const prompt = (stage: string) => `.factory/stages/layout-${stage}.md`;

test("evidence is still required where the factory has a render stage", () => {
  for (const stages of [["review", "render"], ["render"]]) {
    const { evidence, plan, write, commit, run, check, fails } = setup({ record: false });
    for (const stage of stages) write(prompt(stage), stage);
    fails("no manifest");
    const recorded = run(["record", plan, evidence]);
    assert.equal(recorded.status, 0, recorded.stderr);
    const passed = check();
    assert.equal(passed.status, 0, passed.stderr);
    write(view, 'const old = "#123456";\nconst more = 1;\n');
    commit();
    fails("screen home is stale", "screen list is stale");
  }
});

test("a factory with a layout review and no render stage asks for no evidence, and still refuses a raw color", () => {
  const { dir, write, run } = setup({ record: false });
  write(prompt("review"), "review");
  const check = () => run([], { CHURN_EVIDENCE: join(dir, "no-evidence"), CHURN_PLAN: join(dir, "no-plan.md") });
  const passed = check();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /No evidence is checked: this factory has no render stage\./);
  write(view, 'const old = "#123456";\nconst added = "#abcdef";\n');
  const colored = check();
  assert.equal(colored.status, 1, colored.stdout);
  assert.match(colored.stderr, /raw color #abcdef/);
  assert.doesNotMatch(colored.stderr, /manifest/);
  write(view, 'const old = "#123456";\n');
  write(prompt("render"), "render");
  const rendered = check();
  assert.equal(rendered.status, 1, rendered.stdout);
  assert.match(rendered.stderr, /no-plan\.md/);
});

test("a new raw color fails with and without evidence, and an old one passes", () => {
  const { write, commit, run } = setup({ record: false });
  const passed = () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No evidence was asked for/);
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
  const { write, git, run } = setup({ record: false });
  git("checkout", "-q", "--detach");
  git("branch", "-q", "-D", "main", "work");
  const passed = run();
  assert.equal(passed.status, 0, passed.stderr);
  write(view, 'const old = "#123456";\nconst added = "#abcdef";\n');
  const failed = run();
  assert.equal(failed.status, 1, failed.stdout);
  assert.ok(failed.stderr.includes(`${view}:2: raw color #abcdef`), failed.stderr);
});
