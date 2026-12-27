import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { directorySource, loadDefinition } from "@churn/definition";
import { runCheck } from "../src/checks.ts";
import { adaptationGoal, renderStarter, type StarterMetadata } from "../src/onboard-starter.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "churn-starter-")));
for (const name of Object.keys(process.env)) if (/^(GIT_|HC_|SF_|XDG_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
  HOME: join(root, "h"),
  HC_SESSION: `sfs${randomBytes(3).toString("hex")}`,
  CHURN_STATE_DIR: join(root, "state"),
  CHURN_CONFIG_DIR: join(root, "config"),
});
mkdirSync(process.env.HOME!);
after(() => rmSync(root, { recursive: true, force: true }));

// Text that YAML or `String.replace` would read as something else.
const metadata: StarterMetadata = {
  id: "null",
  account: "off",
  owner: 'a: "b" # {{target}} $$ $1 \\n',
  name: "yes",
  target: "release/$&#1",
};

const PATHS = [
  "factory.yaml",
  "rules.md",
  "runners/mac.yaml",
  "stages/implement.md",
  "stages/plan.md",
  "stages/review.md",
  ...["curator", "foreman", "implementer", "lead", "planner", "reviewer", "spiker", "tester-fixer"].map(
    (name) => `workers/${name}/worker.md`,
  ),
].map((path) => `.factory/${path}`);

test("the adaptation goal asks for evidence and is no part of the starter", async () => {
  const goal = await adaptationGoal();
  const text = goal.replace(/\s+/g, " ");
  for (const phrase of [
    "Change files only in `.churn-home/`",
    "Nothing of this work order lands",
    "the file and line that show it",
    "in the plan and again in the implementer's summary",
    "report `needs_input`",
    "open questions",
    "Never guess",
    "`sh -c` from the repository root, without the owner's shell profile",
    "a patch of the project home",
    "Read it before applying it",
    "`churn home approve`",
    "Nothing is pushed",
  ]) {
    assert.ok(text.includes(phrase), phrase);
  }
  assert.doesNotMatch(goal, /\{\{|\}\}|kind"?: "?spike/);

  const lines = goal.split("\n").filter((line) => line.length > 40);
  for (const [path, content] of Object.entries(await renderStarter(metadata))) {
    assert.doesNotMatch(path, /adapt-factory/);
    for (const line of lines) assert.ok(!content.includes(line), `${path}: ${line}`);
  }
});

test("the rendered starter is a valid stackless factory", async () => {
  const files = await renderStarter(metadata);
  assert.deepEqual(await renderStarter(metadata), files);
  assert.deepEqual(Object.keys(files), PATHS);
  for (const text of Object.values(files)) assert.doesNotMatch(text, /\b(npm|nvm|node_modules|ai-memory)\b/);

  const repo = join(root, "repo");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
  git("init", "-q", "-b", metadata.target);
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-q", "-m", "factory");

  const loaded = await loadDefinition(directorySource(repo));
  assert.deepEqual(loaded.problems, []);
  assert.ok(loaded.ok);
  const { definition } = loaded;
  assert.equal(definition.id, metadata.id);
  assert.equal(definition.account, metadata.account);
  assert.equal(definition.name, metadata.name);
  assert.deepEqual(definition.repository, { owner: metadata.owner, name: metadata.name });
  assert.deepEqual(definition.merge, { policy: "auto", target: metadata.target });
  assert.deepEqual(definition.limits, { workers: 4, attempts: 3 });
  assert.deepEqual(definition.protectedPaths, [
    ".factory/**",
    ".env*",
    "**/*.pem",
    "**/*.key",
    "**/*secret*",
    "**/*credential*",
  ]);

  const roles = Object.values(definition.roles);
  assert.deepEqual(
    Object.fromEntries(roles.map((role) => [role.name, [role.kind, role.harness.type, role.harness.model]])),
    {
      curator: ["curator", "pi", "openai-codex/gpt-6.2-sol"],
      foreman: ["foreman", "pi", "openai-codex/gpt-6.2-sol"],
      implementer: ["implement", "claude-code", "sonnet"],
      lead: ["lead", "pi", "openai-codex/gpt-6-luna"],
      planner: ["spec", "claude-code", "opus"],
      reviewer: ["review", "claude-code", "opus"],
      spiker: ["custom", "claude-code", "sonnet"],
      "tester-fixer": ["verify", "claude-code", "opus"],
    },
  );
  for (const role of roles) {
    assert.deepEqual([role.setupCommands, role.hooks, role.mcpServers], [[], [], {}], role.name);
    // The lead changes nothing, and names no guidance so that its run stays small.
    const rules = role.name === "lead" ? [] : [".factory/rules.md"];
    assert.deepEqual(role.guidance.map(({ path }) => path), rules, role.name);
  }
  assert.match(files[".factory/rules.md"]!, /Never add factory files to the code/);

  assert.equal(definition.start, "plan");
  assert.deepEqual(
    Object.values(definition.stages).map((stage) => [
      stage.name,
      stage.role,
      stage.action,
      stage.checks,
      stage.gate,
      stage.to.map((edge) => [edge.to, ...edge.outcomes]),
    ]),
    [
      ["plan", "planner", "work", [], undefined, [["implement", "done"]]],
      ["implement", "implementer", "work", ["typecheck"], undefined, [["review", "done"]]],
      ["spike", "spiker", "work", ["install", "typecheck", "test"], undefined, [["review", "done"]]],
      ["review", "reviewer", "work", [], undefined, [["implement", "changes_requested"], ["merge", "approve"]]],
      ["finish", "tester-fixer", "work", ["typecheck", "test"], undefined, [["merge", "done"]]],
      ["merge", "foreman", "merge", [], undefined, [["end", "done"]]],
    ],
  );

  assert.deepEqual(
    Object.entries(definition.checks).map(([name, check]) => [
      name,
      check.timeoutMinutes,
      check.workerDefault,
      check.runFiles,
    ]),
    [
      ["install", 5, false, undefined],
      ["typecheck", 5, undefined, undefined],
      ["test", 15, undefined, undefined],
    ],
  );
  for (const [name, check] of Object.entries(definition.checks)) {
    const log = join(root, "logs", `${name}.log`);
    const result = await runCheck({ name, ...check }, repo, log, process.env, { quiet: true });
    assert.ok(result.passed, name);
    assert.equal(readFileSync(log, "utf8"), `PLACEHOLDER ${name}: nothing done\n`);
  }
});
