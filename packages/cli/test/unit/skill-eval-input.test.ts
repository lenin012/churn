import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { FactoryDefinition } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { openDb, setWorkerHarness } from "../../src/db.ts";
import { loadScenarios, loadShippedScenarios, parseScenarios, previewSkillDelivery, resolveSkillEvalInput, resolveSkillPlacement, saveScenarios, savedScenariosPath } from "../../src/skill-eval-input.ts";
import { planSkillTrials } from "../../src/skill-eval-trials.ts";
import type { Factory } from "../../src/start.ts";

test("preview resolves the approved home and chosen harness without writing to either repository", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "skill-preview-")));
  const repo = join(root, "repo");
  const home = join(root, "home");
  const config = join(root, "config");
  const previous = { CHURN_STATE_DIR: process.env.CHURN_STATE_DIR, CHURN_CONFIG_DIR: process.env.CHURN_CONFIG_DIR, HC_SESSION: process.env.HC_SESSION };
  Object.assign(process.env, { CHURN_STATE_DIR: join(root, "state"), CHURN_CONFIG_DIR: config, HC_SESSION: "skill-preview-test" });
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (path: string, contents: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, contents); };
  try {
    for (const dir of [repo, home]) {
      mkdirSync(dir);
      git(dir, "init", "-b", "main");
      git(dir, "config", "user.name", "Test");
      git(dir, "config", "user.email", "test@example.test");
      git(dir, "config", "commit.gpgsign", "false");
    }
    write(join(home, ".factory/factory.yaml"), `schemaVersion: "0.2.0"
name: test
repositories: [{ owner: example, name: test }]
workerDefaults:
  harness: { type: claude-code, model: sonnet }
x-churn:
  id: t
  account: personal
  merge: { target: main }
  limits: { attempts: 2 }
blueprint:
  worker: foreman
  start: { to: work }
  stages:
    work: { worker: implementer, prompt: Work., to: end }
`);
    write(join(home, ".factory/workers/foreman/worker.md"), "---\ndescription: Foreman\nworkerRole: foreman\nharness: { type: pi, model: fake/fake }\n---\nForeman.\n");
    write(join(home, ".factory/workers/implementer/worker.md"), "---\ndescription: Implementer\nworkerRole: implement\nx-churn:\n  alternateHarness: { type: codex, model: gpt-6.1-terra }\n---\nImplement.\n");
    const skill = join(home, ".factory/skills/sample");
    const skillText = "---\nname: sample\ndescription: A sample skill.\n---\napproved skill\n";
    write(join(skill, "SKILL.md"), skillText);
    git(home, "add", ".factory");
    git(home, "commit", "-m", "approved factory");
    const approved = git(home, "rev-parse", "HEAD");
    git(repo, "commit", "--allow-empty", "-m", "code");
    write(join(config, "config.yaml"), JSON.stringify({ side: "personal", accounts: { personal: {} }, trees: [{ path: repo, accounts: ["personal"] }], factories: [{ path: repo, home: { path: home, commit: approved } }] }));
    const db = openDb(statePaths(process.env).db);
    try { setWorkerHarness(db, repo, "codex"); } finally { db.close(); }
    const snapshot = (dir: string) => [git(dir, "config", "--local", "--list"), git(dir, "status", "--porcelain=v1", "--untracked-files=all")];
    const before = [snapshot(repo), snapshot(home)];
    const result = await resolveSkillEvalInput(repo, skill);
    assert.equal(result.repo, repo);
    assert.equal(result.factory.home, home);
    assert.equal(result.factory.homeCommit, approved);
    assert.equal(result.role.harness.type, "codex");
    assert.equal(result.role.harness.model, "gpt-6.1-terra");
    assert.equal(result.candidate.files["SKILL.md"], skillText);
    assert.deepEqual(result.recipients, ["foreman", "implementer"]);
    assert.deepEqual([snapshot(repo), snapshot(home)], before);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("placement respects local overrides even when their contents match, and preserves other skills", async () => {
  const root = mkdtempSync(join(tmpdir(), "skill-placement-"));
  const shared = join(root, ".factory", "skills", "sample");
  const local = join(root, ".factory", "workers", "first", "skills", "sample");
  const outside = join(root, "outside", "sample");
  for (const dir of [shared, local, outside]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "same\n");
  }
  const skill = { name: "sample", files: { "SKILL.md": "same\n" } };
  const other = { name: "other", files: { "SKILL.md": "other" } };
  const factory = { config: { factories: [] }, definition: { roles: {
    first: { name: "first", skills: [skill, other] },
    second: { name: "second", skills: [skill] },
  } } } as unknown as Factory;
  try {
    assert.deepEqual((await resolveSkillPlacement(factory, root, shared, "first")).recipients, ["second"]);
    assert.deepEqual((await resolveSkillPlacement(factory, root, local, "second")).recipients, ["first"]);
    const added = await resolveSkillPlacement(factory, root, outside, "first");
    assert.equal(added.placement, "outside");
    assert.deepEqual(added.recipients, ["first"]);
    assert.deepEqual(added.role.skills.map((s) => s.name), ["sample", "other"]);
    assert.deepEqual(added.baselineSkill, skill);
    assert.deepEqual(readdirSync(outside), ["SKILL.md"]);
    await assert.rejects(resolveSkillPlacement(factory, root, shared, "missing"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("saved scenario directories cannot be symlinks", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "skill-eval-links-")));
  const repo = join(root, "repo"), skill = join(root, "skill"), state = join(root, "state");
  for (const path of [repo, skill, state]) mkdirSync(path);
  mkdirSync(join(state, "skill-eval"));
  symlinkSync(repo, join(state, "skill-eval", "scenarios"));
  try {
    const definition = { checks: {} } as FactoryDefinition;
    await assert.rejects(loadScenarios(state, skill, repo, definition), /invalid saved scenario directory/);
    await assert.rejects(saveScenarios(state, skill, repo, definition, {}), /invalid saved scenario directory/);
    assert.deepEqual(readdirSync(repo), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("delivery previews each resolved recipient's harness and separates carrying from reads", () => {
  const candidate = { name: "sample", files: { "SKILL.md": "---\nname: sample\ndescription: Example\n---\nInstructions\n", "reference.md": "Reference" } };
  const other = { name: "other", files: { "SKILL.md": "Other instructions" } };
  const roles = Object.fromEntries(["claude-code", "codex", "pi"].map((type) =>
    [type, { name: type, harness: { type }, skills: [candidate, other] }]));
  const factory = { definition: { roles } } as unknown as Factory;
  const placement = { candidate, placement: "shared" as const, recipients: ["claude-code", "codex", "pi"], role: roles.codex! } as unknown as Parameters<typeof previewSkillDelivery>[1];
  const [claude, codex, pi] = previewSkillDelivery(factory, placement, "/run");
  assert.equal(claude!.delivery, "plugin");
  assert.deepEqual(claude!.paths, ["/run/plugin/skills/sample/SKILL.md", "/run/plugin/skills/sample/reference.md", "/run/plugin/skills/other/SKILL.md"]);
  assert.equal(claude!.estimate.alwaysCarried, Math.ceil(Buffer.byteLength("---\nname: sample\ndescription: Example\n---\n\n") / 4));
  assert.equal(codex!.delivery, "file-path listing");
  assert.deepEqual(codex!.paths, ["/run/skills/sample/SKILL.md", "/run/skills/sample/reference.md", "/run/skills/other/SKILL.md"]);
  const listing = `# Skills\n\nRead a skill's files when its task fits:\n\n${codex!.paths.map((path) => `- \`${path}\``).join("\n")}`;
  assert.equal(codex!.estimate.alwaysCarried, Math.ceil(Buffer.byteLength(listing) / 4));
  const read = Math.ceil(Buffer.byteLength(Object.values(candidate.files).concat(Object.values(other.files)).join("\n")) / 4);
  assert.equal(claude!.estimate.onRead, read);
  assert.equal(codex!.estimate.onRead, read);
  assert.equal(codex!.withoutEstimate.onRead, Math.ceil(Buffer.byteLength("Other instructions") / 4));
  assert.equal(claude!.withoutEstimate.onRead, Math.ceil(Buffer.byteLength("Other instructions") / 4));
  assert.equal(pi!.delivery, "none");
  assert.deepEqual(pi!.paths, []);
  assert.equal(pi!.estimate.alwaysCarried, 0);
  assert.equal(pi!.estimate.onRead, 0);
  assert.match(claude!.estimate.approximation, /not provider token counts/);
  const outside = { ...placement, placement: "outside" as const, recipients: ["codex"], role: { ...placement.role, skills: [candidate] } };
  assert.equal(previewSkillDelivery(factory, outside, "/run")[0]!.paths.length, 2);
});

test("only the candidate's own evals folder is left out of its delivery, wherever it is placed", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "skill-delivery-")));
  const repo = join(root, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const tokens = (texts: string[]) => Math.ceil(Buffer.byteLength(texts.join("\n"), "utf8") / 4);
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.test");
    git("config", "commit.gpgsign", "false");
    git("commit", "--allow-empty", "-m", "first");
    const pin = git("rev-parse", "HEAD");
    const files = { "SKILL.md": "instructions", "reference.md": "reference", "reference/evals/x.md": "nested",
      "evals/one.json": JSON.stringify({ title: "Task", brief: "Work", kind: "fits", checks: [], startCommit: pin }) };
    const delivered = ["SKILL.md", "reference.md", "reference/evals/x.md"];
    const other = { name: "other", files: { "SKILL.md": "other", "evals/kept.json": "{}" } };
    for (const [placement, path] of [["outside", "outside/sample"], ["shared", ".factory/skills/sample"],
      ["local", ".factory/workers/first/skills/sample"]] as const) {
      const project = join(root, placement);
      const folder = join(project, path);
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(folder, name, ".."), { recursive: true });
        writeFileSync(join(folder, name), text);
      }
      // The definition loader keeps the scenario files of a factory's skill.
      const skills = placement === "outside" ? [other] : [{ name: "sample", files }, other];
      const factory = { config: { factories: [] }, definition: { roles: {
        first: { name: "first", harness: { type: "codex" }, permissions: { access: "write" }, skills },
      } } } as unknown as Factory;

      const resolved = await resolveSkillPlacement(factory, project, folder, "first");
      assert.equal(resolved.placement, placement);
      assert.deepEqual(Object.keys(resolved.candidate.files).sort(), delivered);

      const [preview] = previewSkillDelivery(factory, resolved, "/run");
      assert.deepEqual(preview!.paths.toSorted(), [...delivered.map((name) => `/run/skills/sample/${name}`),
        "/run/skills/other/SKILL.md", "/run/skills/other/evals/kept.json"].sort());
      assert.equal(preview!.estimate.onRead, tokens(["instructions", "reference", "nested", "other", "{}"]));

      const scenarios = (await loadShippedScenarios(folder, repo, { checks: {} } as FactoryDefinition))!;
      assert.deepEqual(scenarios.map((scenario) => [scenario.id, scenario.commit]), [["one", pin]]);
      const [withArm] = planSkillTrials(scenarios, resolved, 1).trials;
      assert.deepEqual(Object.keys(withArm!.role.skills.find((skill) => skill.name === "sample")!.files).sort(), delivered);
      assert.deepEqual(withArm!.role.skills.find((skill) => skill.name === "other"), other);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("scenarios pin one default and copy declared checks", () => {
  const checks = { unit: { run: "test", timeoutMinutes: 1, required: true } };
  let calls = 0;
  const row = { title: "A task", brief: "Do it", kind: "fits", checks: ["unit"] };
  const parsed = parseScenarios({ first: row, second: row }, checks, () => { calls++; return "a".repeat(40); }, (id) => id);
  assert.equal(calls, 1);
  assert.equal(parsed[0]!.commit, parsed[1]!.commit);
  checks.unit.run = "changed";
  assert.equal(parsed[0]!.checks.unit!.run, "test");
});

test("shipped scenarios reject invalid directory entries and data", async () => {
  const root = mkdtempSync(join(tmpdir(), "skill-evals-"));
  const dir = join(root, "evals");
  const definition = { checks: {} } as FactoryDefinition;
  const row = { title: "Task", brief: "Work", kind: "fits", checks: [], startCommit: "a".repeat(40) };
  const load = () => loadShippedScenarios(root, root, definition);
  try {
    assert.equal(await load(), undefined);
    symlinkSync(root, dir);
    await assert.rejects(load());
    rmSync(dir);
    mkdirSync(dir);
    await assert.rejects(load());
    for (const name of ["Bad.json", "task.txt"]) {
      writeFileSync(join(dir, name), "{}");
      await assert.rejects(load());
      rmSync(join(dir, name));
    }
    mkdirSync(join(dir, "nested"));
    await assert.rejects(load());
    rmSync(join(dir, "nested"), { recursive: true });
    symlinkSync(join(root, "outside.json"), join(dir, "task.json"));
    await assert.rejects(load());
    rmSync(join(dir, "task.json"));
    for (const value of ["{", JSON.stringify({ ...row, extra: true }), JSON.stringify({ ...row, kind: "control" }), JSON.stringify({ ...row, checks: ["missing"] }), JSON.stringify({ ...row, startCommit: "HEAD" }), JSON.stringify({ ...row, startCommit: null })]) {
      writeFileSync(join(dir, "task.json"), value);
      await assert.rejects(load());
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("shipped scenarios resolve commits in the target repository and freeze checks", async () => {
  const root = mkdtempSync(join(tmpdir(), "skill-evals-git-"));
  const repo = join(root, "repo");
  const skill = join(root, "skill");
  const dir = join(skill, "evals");
  mkdirSync(repo);
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const checks = { unit: { run: "test", timeoutMinutes: 1, required: true } };
  const definition = { checks } as unknown as FactoryDefinition;
  const row = { title: "Task", brief: "Work", kind: "fits", checks: ["unit"] };
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.test");
    git("config", "commit.gpgsign", "false");
    git("commit", "--allow-empty", "-m", "first");
    const first = git("rev-parse", "HEAD");
    git("config", "init.defaultBranch", "main");
    git("commit", "--allow-empty", "-m", "second");
    const head = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "one.json"), JSON.stringify(row));
    writeFileSync(join(dir, "two.json"), JSON.stringify({ ...row, startCommit: first }));
    writeFileSync(join(dir, "three.json"), JSON.stringify(row));
    const scenarios = (await loadShippedScenarios(skill, repo, definition))!;
    assert.deepEqual(scenarios.map((s) => s.commit), [head, head, first]);
    checks.unit.run = "changed";
    assert.equal(scenarios[0]!.checks.unit!.run, "test");
    writeFileSync(join(dir, "two.json"), JSON.stringify({ ...row, startCommit: "f".repeat(40) }));
    await assert.rejects(loadShippedScenarios(skill, repo, definition));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("scenarios refuse malformed data, unknown checks and revision expressions", () => {
  const row = { title: "A task", brief: "Do it", kind: "fits", checks: [] };
  const parse = (value: unknown) => parseScenarios({ one: value }, {}, () => "a".repeat(40), () => { throw new Error("foreign commit"); });
  for (const change of [{ title: "two\nlines" }, { extra: true }, { checks: ["other"] }, { startCommit: "HEAD" }, { startCommit: "b".repeat(40) }, { commit: "a".repeat(40) }, { kind: "control" }]) {
    assert.throws(() => parse({ ...row, ...change }));
  }
});

test("saved sets are isolated, validated and published without replacement", async () => {
  const root = mkdtempSync(join(tmpdir(), "skill-evals-save-"));
  const repo = join(root, "repo");
  const otherRepo = join(root, "other-repo");
  const skill = join(root, "one", "skill");
  const otherSkill = join(root, "two", "skill");
  const state = join(root, "state");
  for (const path of [repo, otherRepo, skill, otherSkill]) mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const definition = { checks: {} } as FactoryDefinition;
  const row = { title: "Task", brief: "Work", kind: "fits", checks: [] };
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.test");
    git("config", "commit.gpgsign", "false");
    git("commit", "--allow-empty", "-m", "first");
    git("config", "init.defaultBranch", "main");
    const head = git("rev-parse", "HEAD");
    assert.notEqual(savedScenariosPath(state, repo, skill), savedScenariosPath(state, repo, otherSkill));
    assert.notEqual(savedScenariosPath(state, repo, skill), savedScenariosPath(state, otherRepo, skill));
    await assert.rejects(saveScenarios(state, skill, repo, definition, { bad: { ...row, extra: true } }));
    assert.equal(await loadScenarios(state, skill, repo, definition), undefined);
    const results = await Promise.allSettled([
      saveScenarios(state, skill, repo, definition, { one: row }),
      saveScenarios(state, skill, repo, definition, { two: row }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    const saved = await loadScenarios(state, skill, repo, definition);
    assert.equal(saved?.length, 1);
    assert.equal(saved?.[0]?.commit, head);
    await assert.rejects(saveScenarios(state, skill, repo, definition, { again: row }));
    assert.equal(await loadScenarios(state, otherSkill, repo, definition), undefined);
    assert.equal(git("status", "--porcelain"), "");
    assert.deepEqual(readdirSync(skill), []);
    const shipped = join(skill, "evals");
    mkdirSync(shipped);
    writeFileSync(join(shipped, "shipped.json"), JSON.stringify(row));
    assert.equal((await loadScenarios(state, skill, repo, definition))?.[0]?.id, "shipped");
    writeFileSync(join(shipped, "shipped.json"), "{}");
    await assert.rejects(loadScenarios(state, skill, repo, definition));
    rmSync(shipped, { recursive: true });
    writeFileSync(savedScenariosPath(state, repo, skill), "{}");
    await assert.rejects(loadScenarios(state, skill, repo, definition));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
