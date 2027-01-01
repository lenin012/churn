import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { directorySource, loadDefinition } from "@churn/definition";
import { runCheck } from "../../src/checks.ts";
import { isLineAssembly } from "../../src/line-assembly.ts";
import { adaptationGoal, renderStarter, type StarterMetadata } from "../../src/onboard-starter.ts";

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
  "stages/architecture-assess.md",
  "stages/architecture-implement.md",
  "stages/architecture-plan.md",
  "stages/architecture-review.md",
  "stages/implement.md",
  "stages/line-assembly-implement.md",
  "stages/line-assembly-plan.md",
  "stages/line-assembly-review.md",
  "stages/plan.md",
  "stages/review.md",
  ...["architect", "curator","foreman", "implementer", "lead", "planner", "reviewer", "spiker", "tester-fixer"].map(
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

const MODELS = {
  curator: "anthropic/example-model",
  foreman: "anthropic/example-model",
  lead: "anthropic/example-small",
};

test("given models land in the pi roles and nowhere else", async () => {
  const plain = await renderStarter(metadata);
  const files = await renderStarter(metadata, MODELS);
  const changed = Object.keys(files).filter((path) => files[path] !== plain[path]);
  assert.deepEqual(changed, ["curator", "foreman", "lead"].map((name) => `.factory/workers/${name}/worker.md`));

  const dir = join(root, "modelled");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  execFileSync("git", ["init", "-q", "-b", metadata.target, dir]);
  const loaded = await loadDefinition(directorySource(dir));
  assert.ok(loaded.ok, JSON.stringify(loaded.problems));
  for (const [name, model] of Object.entries(MODELS)) assert.equal(loaded.definition.roles[name]!.harness.model, model);
});

// `churn onboard` on a work installation, with fake executables for all tools but git.
const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const bin = join(root, "bin");
mkdirSync(bin);
const script = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
for (const tool of ["claude", "pi", "hc"]) script(tool, "echo 1.0.0");
script("git", `exec '${realGit}' "$@"`);
script("wt", 'if [ "$1" = --version ]; then echo 1.0.0; else echo main; fi');

const GATEWAY = "https://gateway.example.invalid";
const configDir = process.env.CHURN_CONFIG_DIR!;
const configText = () => readFileSync(join(configDir, "config.yaml"), "utf8");
const trusted: Record<string, { hasTrustDialogAccepted: boolean }> = {};

/**
 * A checkout, and a work installation that can onboard it unless the options break it. The config spells the token's
 * command so that only its output holds the word "sesame".
 */
function workSetup(name: string, { models = true, model = MODELS.foreman, address = GATEWAY, token = "echo ses''ame" } = {}) {
  rmSync(configDir, { recursive: true, force: true });
  rmSync(process.env.CHURN_STATE_DIR!, { recursive: true, force: true });
  const repo = join(root, name);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", [
    "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-q", "--allow-empty", "-m", "first",
  ]);
  trusted[repo] = { hasTrustDialogAccepted: true };
  writeFileSync(join(process.env.HOME!, ".claude.json"), JSON.stringify({ projects: trusted }));
  const pi = join(root, `${name}-pi`);
  mkdirSync(pi);
  writeFileSync(join(pi, "models.json"), JSON.stringify({ providers: { anthropic: { baseUrl: address } } }));
  const piModels = models ? `piModels: { default: ${model}, lead: ${MODELS.lead} }, ` : "";
  mkdirSync(configDir);
  writeFileSync(
    join(configDir, "config.yaml"),
    `trees: [{ path: '${root}', accounts: [work] }]\n` +
      `accounts:\n  work: { piSignInDir: '${pi}', ${piModels}env: { ANTHROPIC_BASE_URL: '${GATEWAY}' }, ` +
      `secretEnv: { ANTHROPIC_AUTH_TOKEN: G } }\n` +
      `secrets: { G: { command: [/bin/sh, -c, ${JSON.stringify(token)}] } }\n`,
  );
  return repo;
}

// The preload ends the detached lead or wake that a hand-in starts.
const IDLE = `if (["lead-run", "wake-run"].includes(process.argv[2])) process.exit(0);`;
const onboard = (repo: string, side = ["--side", "work"]) =>
  spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../../src/main.ts", import.meta.url)), "onboard", repo, ...side, "--yes"],
    {
      encoding: "utf8",
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC_)/.test(name))),
        PATH: bin,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.invalid",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.invalid",
        NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(IDLE)}`,
      },
    },
  );

test("a work onboarding renders the account's models, once", () => {
  const repo = workSetup("atwork");
  const first = onboard(repo);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /atwork\/adapt-the-factory\n/);
  for (const [name, model] of Object.entries(MODELS)) {
    const worker = readFileSync(join(configDir, "homes/atwork/.factory/workers", name, "worker.md"), "utf8");
    assert.ok(worker.includes(`\n  model: ${JSON.stringify(model)}\n`), worker);
  }
  assert.match(configText(), /^side: work$/m);
  assert.doesNotMatch(first.stdout + first.stderr + configText(), /sesame/);

  const before = configText();
  const again = onboard(repo);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^No changes: atwork\/adapt-the-factory\n/);
  assert.equal(configText(), before);
});

test("a new starter factory declares its effort and cache lifetime", async () => {
  const repo = workSetup("defaults");
  const result = onboard(repo);
  assert.equal(result.status, 0, result.stderr);

  const loaded = await loadDefinition(directorySource(join(configDir, "homes/defaults")));
  assert.deepEqual(loaded.problems, []);
  assert.ok(loaded.ok);
  const roles = Object.values(loaded.definition.roles);
  const claude = roles.filter((role) => role.harness.type === "claude-code");
  assert.deepEqual(
    Object.fromEntries(claude.map((role) => [role.name, [role.harness.effort, role.promptCacheTtl]])),
    {
      architect: ["high", "5m"],
      implementer: ["medium", "5m"],
      planner: ["high", "5m"],
      reviewer: ["medium", "5m"],
      spiker: ["medium", "5m"],
      "tester-fixer": ["medium", "1h"],
    },
  );
  const pi = roles.filter((role) => role.harness.type === "pi");
  assert.deepEqual(pi.map((role) => role.name).sort(), ["curator", "foreman", "lead"]);
  for (const role of pi) {
    assert.equal(Object.hasOwn(role.harness, "effort"), false, role.name);
    assert.equal(Object.hasOwn(role, "promptCacheTtl"), false, role.name);
  }
});

test("a work onboarding that cannot run its models writes nothing", () => {
  for (const [name, options, problem] of [
    ["nomodels", { models: false }, /names no pi models[\s\S]*churn onboard/],
    ["othermodel", { model: "openai-codex/example-model" }, /role "curator" runs model[\s\S]*piModels[\s\S]*churn onboard/],
    ["mismatch", { address: "https://elsewhere.example.invalid" }, /providers\.anthropic\.baseUrl[\s\S]*churn onboard/],
    ["notoken", { token: "true" }, /got no gateway token[\s\S]*churn onboard/],
  ] as const) {
    const repo = workSetup(name, options);
    const before = configText();
    const result = onboard(repo);
    assert.equal(result.status, 1, `${name}: ${result.stdout}`);
    assert.match(result.stderr, problem, name);
    assert.equal(configText(), before, name);
    assert.ok(!existsSync(join(configDir, "homes")) && !existsSync(process.env.CHURN_STATE_DIR!), name);
  }
});

test("a registered home whose roles leave the gateway is refused before the side is declared", () => {
  const repo = workSetup("moved");
  const unsided = onboard(repo, []);
  assert.equal(unsided.status, 0, unsided.stderr);
  const before = configText();
  assert.match(before, /homes\/moved/);

  const result = onboard(repo);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /role "foreman" runs model "openai-codex\/.*worker\.md[\s\S]*churn onboard/);
  assert.equal(configText(), before);
  assert.doesNotMatch(before, /^side:/m);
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
      architect: ["spec", "claude-code", "opus"],
      curator: ["curator", "pi","openai-codex/gpt-6.2-sol"],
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

  // The starter's roles read Git as this repository's own roles of the same name do.
  const source = fileURLToPath(new URL("../../../..", import.meta.url));
  const live = await loadDefinition({ ...directorySource(source), defaultBranch: undefined });
  assert.ok(live.ok, JSON.stringify(live.problems));
  const gitReads = (roles: typeof definition.roles, name: string) => {
    const { access, unlisted, allow } = roles[name]!.permissions;
    return { access, unlisted, rules: allow.filter((rule) => rule.startsWith("Bash(git ")) };
  };
  for (const name of ["implementer", "planner", "reviewer", "tester-fixer"]) {
    const starter = gitReads(definition.roles, name);
    assert.ok(starter.rules.length > 0, name);
    assert.deepEqual(starter, gitReads(live.definition.roles, name), name);
  }
  assert.doesNotMatch(readFileSync(join(source, "docs/plan/BACKLOG.md"), "utf8"), /allow list refuses harmless read-only commands/);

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

  assert.deepEqual(Object.keys(definition.lanes ?? {}), ["build", "architecture", "line-assembly"]);
  const { build, "line-assembly": assembly } = definition.lanes!;
  assert.deepEqual(build!.stages, definition.stages);
  assert.equal(build!.start, definition.start);
  assert.deepEqual(build!.checks, definition.checks);
  assert.ok(isLineAssembly(definition, "line-assembly"));
  assert.deepEqual(
    Object.values(assembly!.stages).map((stage) => [
      stage.name,
      stage.role,
      stage.action,
      stage.checks,
      stage.gate,
      stage.to.map((edge) => [edge.to, ...edge.outcomes]),
    ]),
    [
      ["plan", "planner", "work", [], undefined, [["implement", "done"]]],
      ["implement", "implementer", "work", ["typecheck", "definition"], undefined, [["review", "done"]]],
      ["review", "reviewer", "work", [], undefined, [["implement", "changes_requested"], ["merge", "approve"]]],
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
