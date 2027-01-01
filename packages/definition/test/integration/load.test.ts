import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { diffDefinitions, directorySource, laneDefinition, LaneError, loadDefinition, resolveLane } from "../../src/index.ts";
import { definitionOf, exampleFiles, exampleRepo, load, replace, type Files } from "../helpers.ts";

const example = await exampleFiles();
const factory = ".factory/factory.yaml";
const planner = ".factory/workers/planner/worker.md";
const runner = ".factory/runners/mac.yaml";
const suite = ".factory/benchmarks/core/suite.yaml";
const task = ".factory/benchmarks/core/tasks/wt-remove-missing-branch.yaml";

const inFactory = (from: string, to: string) => (files: Files) => replace(files, factory, from, to);
const add = (path: string, text: string) => (files: Files) => ({ ...files, [path]: text });
const edit = (path: string, from: string, to: string) => (files: Files) => replace(files, path, from, to);

test("the PLAN section 3 example loads with no problems", async () => {
  const result = await loadDefinition(directorySource(exampleRepo));
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  const d = result.definition;
  assert.match(result.hash, /^[0-9a-f]{64}$/);
  assert.equal(d.id, "churn");
  assert.equal(d.account, "personal");
  assert.equal(d.foreman, "foreman");
  assert.equal(d.start, "plan");
  assert.deepEqual(d.roles.planner!.harness, { type: "claude-code", model: "opus", effort: "high" });
  assert.deepEqual(d.roles.reviewer!.harness, { type: "claude-code", model: "opus" });
  assert.deepEqual(d.roles.implementer!.setupCommands, ["npm ci"]);
  assert.deepEqual(d.roles.foreman!.permissions, { access: "read", unlisted: "deny", allow: [], deny: [] });
  assert.deepEqual(d.roles.implementer!.skills.map((s) => s.name), ["durable-tasks"]);
  assert.match(d.stages.plan!.prompt, /^Write a plan/);
  assert.deepEqual(d.stages.plan!.to, [{ to: "implement", outcomes: ["done"] }]);
  assert.deepEqual(d.stages.review!.gate?.answers, ["merge", "revise"]);
  assert.equal(d.stages.implement!.attempts, 3);
  assert.equal(d.checks.test!.required, true);
  assert.equal(d.suites.core!.tasks[0]!.baseCommit, "0".repeat(40));
  assert.deepEqual(d.suites.core!.configurations[1]!.overrides.implementer, { type: "claude-code", model: "opus" });
});

test("this repository's definition declares the curator", async () => {
  const result = await loadDefinition(directorySource(fileURLToPath(new URL("../../../..", import.meta.url))));
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  const curator = result.definition.roles.curator!;
  assert.equal(curator.kind, "curator");
  assert.deepEqual(curator.harness, { type: "pi", model: "openai-codex/gpt-6.2-sol" });
  assert.deepEqual(curator.hooks, []);
  assert.deepEqual(curator.mcpServers, {});
  assert.deepEqual(curator.guidance.map((g) => g.path), ["AGENTS.md", "docs/adr/README.md"]);
  assert.deepEqual(curator.permissions.deny, [
    "Read(.env*)",
    "Read(**/*.pem)",
    "Read(**/*.key)",
    "Read(**/*secret*)",
    "Read(**/*credential*)",
  ]);
  assert.ok(Object.values(result.definition.stages).every((s) => s.role !== "curator"));
});

test("this repository's definition declares the lead", async () => {
  const result = await loadDefinition(directorySource(fileURLToPath(new URL("../../../..", import.meta.url))));
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  const lead = result.definition.roles.lead!;
  assert.equal(lead.kind, "lead");
  assert.deepEqual(lead.harness, { type: "pi", model: "openai-codex/gpt-6-luna" });
  assert.deepEqual(lead.hooks, []);
  assert.deepEqual(lead.mcpServers, {});
  assert.deepEqual(lead.guidance, []);
});

test("this repository's definition declares the spiker", async () => {
  const result = await loadDefinition(directorySource(fileURLToPath(new URL("../../../..", import.meta.url))));
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  const { roles, stages } = result.definition;
  const { access, unlisted, deny } = roles.spiker!.permissions;
  assert.equal(access, "write");
  assert.equal(unlisted, "auto");
  assert.deepEqual(deny, [
    "Bash(git push)",
    "Bash(git push *)",
    "Bash(git * push)",
    "Bash(git * push *)",
    "Edit(~/.local/state/churn/**)",
    "Edit(~/.config/**)",
    "Edit(~/.claude/**)",
    "Edit(~/.claude.json)",
    "Read(.env*)",
    "Read(**/*.pem)",
    "Read(**/*.key)",
    "Read(**/*secret*)",
    "Read(**/*credential*)",
  ]);
  assert.deepEqual(roles.spiker!.limits, { minutes: 120 });
  assert.deepEqual(
    Object.values(stages).filter((s) => s.role === "spiker").map((s) => s.checks),
    [["install", "typecheck", "unit", "rules", "integration"]],
  );
  assert.equal(roles.implementer!.permissions.unlisted, "deny");
});

test("this repository's definition declares ADR numbering", async () => {
  const result = await loadDefinition(directorySource(fileURLToPath(new URL("../../../..", import.meta.url))));
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  assert.deepEqual(result.definition.adrNumbering, {
    directory: "docs/adr",
    filenamePattern: "^(\\d{4})-.+\\.md$",
  });
});

test("this repository's definition gives no role ai-memory", async () => {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const result = await loadDefinition(directorySource(root));
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  for (const role of Object.values(result.definition.roles)) {
    assert.deepEqual(role.permissions.allow.filter((rule) => rule.includes("ai-memory")), [], role.name);
    assert.deepEqual([role.hooks, role.mcpServers], [[], {}], role.name);
  }
  assert.ok(!result.definition.protectedPaths.includes(".ai-memory.toml"));
  assert.ok(!existsSync(join(root, ".ai-memory.toml")));
});

test("this repository's Claude Code roles cache for five minutes, except the two that wait on checks", async () => {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const result = await loadDefinition(directorySource(root));
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  const roles = Object.values(result.definition.roles);
  const claude = roles.filter((role) => role.harness.type === "claude-code");
  const pi = roles.filter((role) => role.harness.type === "pi");
  assert.equal(claude.length + pi.length, roles.length);
  assert.ok(pi.length > 0);
  const hour = claude.filter((role) => role.promptCacheTtl === "1h");
  assert.deepEqual(hour.map((role) => role.name).sort(), ["integration", "tester-fixer"]);
  for (const role of claude.filter((role) => !hour.includes(role))) assert.equal(role.promptCacheTtl, "5m", role.name);
  for (const role of pi) assert.equal(Object.hasOwn(role, "promptCacheTtl"), false, role.name);
});

test("this repository's Claude Code roles declare their effort, and its Pi roles have none", async () => {
  const root = fileURLToPath(new URL("../../../..", import.meta.url));
  const result = await loadDefinition(directorySource(root));
  assert.deepEqual(result.problems, []);
  assert.ok(result.ok);
  const roles = Object.values(result.definition.roles);
  const claude = roles.filter((role) => role.harness.type === "claude-code");
  assert.deepEqual(Object.fromEntries(claude.map((role) => [role.name, role.harness])), {
    architect: { type: "claude-code", model: "opus", effort: "high" },
    implementer: { type: "claude-code", model: "sonnet", effort: "medium" },
    integration: { type: "claude-code", model: "sonnet", effort: "medium" },
    planner: { type: "claude-code", model: "opus", effort: "high" },
    reviewer: { type: "claude-code", model: "opus", effort: "medium" },
    "rules-tester": { type: "claude-code", model: "opus", effort: "medium" },
    spiker: { type: "claude-code", model: "sonnet", effort: "medium" },
    "tester-fixer": { type: "claude-code", model: "opus", effort: "medium" },
  });
  const pi = roles.filter((role) => role.harness.type === "pi");
  assert.deepEqual(pi.map((role) => role.name).sort(), ["curator", "foreman", "lead"]);
  for (const role of pi) assert.equal(Object.hasOwn(role.harness, "effort"), false, role.name);
});

test("workerDefaults are inherited, overridden by key, and lists are replaced", async () => {
  let files = replace(example, factory, "  runner: mac\n", `  runner: mac
  secrets: [A]
  x-churn:
    guidance: [docs/a.md]
    permissions:
      access: write
      allow: [Read]
`);
  files = replace(files, planner, "    access: read\n", "");
  files = replace(files, planner, "harness:\n  model: opus\n  reasoningLevel: high\n", "secrets: []\nharness:\n  reasoningLevel: low\n");
  files = replace(files, planner, "x-churn:\n", "x-churn:\n  guidance: [./docs/b.md]\n");
  const d = await definitionOf({ ...files, "docs/a.md": "A\r\n", "docs/b.md": "B\n" });
  const role = d.roles.planner!;
  assert.deepEqual(role.harness, { type: "claude-code", model: "sonnet", effort: "low" });
  assert.equal(role.permissions.access, "write");
  assert.deepEqual(role.permissions.allow, ["Read", "Grep", "Glob", "Bash(git log *)", "Bash(git diff *)", "Bash(ls *)"]);
  assert.deepEqual(role.secrets, []);
  assert.deepEqual(role.guidance, [{ path: "docs/b.md", text: "B\n" }]);
  assert.deepEqual(d.roles.foreman!.guidance, [{ path: "docs/a.md", text: "A\n" }]);
  assert.deepEqual(d.roles.foreman!.secrets, ["A"]);
});

test("factory MCP servers reach every role, and a worker's skill wins over the shared one", async () => {
  const skill = "---\nname: durable-tasks\n---\nMine.\n";
  const d = await definitionOf({
    ...replace(example, factory, "workerDefaults:\n", "mcpServers:\n  docs: { url: 'https://example.com/mcp' }\nworkerDefaults:\n"),
    ".factory/workers/planner/skills/durable-tasks/SKILL.md": skill,
  });
  assert.deepEqual(d.roles.planner!.mcpServers, { docs: { url: "https://example.com/mcp" } });
  assert.deepEqual(d.roles.planner!.skills, [{ name: "durable-tasks", files: { "SKILL.md": skill } }]);
});

const hooksJson = ".factory/hooks/a/hooks.json";
const command = { type: "command", command: "true" };
const hooksFile = (events: Record<string, unknown>) => JSON.stringify({ hooks: events });
const withSource = (source: string, text = hooksFile({ Stop: [{ hooks: [command] }] })) => (files: Files) => ({
  ...replace(files, planner, "workerRole: spec", `workerRole: spec\nhooks: [${source}]`),
  [hooksJson]: text,
});
const source = "{ format: claude-code, path: .factory/hooks/a }";
const withFlag = (flag: string) => withSource(source.replace(" }", `, ${flag} }`));

const curator = ".factory/workers/curator/worker.md";
const addCurator = add(curator, "---\nharness:\n  type: pi\n  model: a/b\n  reasoningLevel: high\n---\nCurate.\n");
const withCurator = (from: string, to: string) => (files: Files) => edit(curator, from, to)(addCurator(files));
const lead = ".factory/workers/lead/worker.md";
const addLead = add(lead, "---\nharness:\n  type: pi\n  model: a/b\n  reasoningLevel: high\n---\nLead.\n");
const withLead = (from: string, to: string) => (files: Files) => edit(lead, from, to)(addLead(files));
const driver = ".factory/workers/driver/worker.md";
const addDriver = add(driver, "---\nharness:\n  type: pi\n  model: a/b\n  reasoningLevel: high\n---\nDrive.\n");
const withDriver = (from: string, to: string) => (files: Files) => edit(driver, from, to)(addDriver(files));
const piDefaults = inFactory("    type: claude-code\n    model: sonnet\n", "    type: pi\n    model: c/d\n");

type Case = [name: string, edit: (files: Files) => Files, file: string, path: string];

const numbering = (value: string) => inFactory("  id: churn\n", `  id: churn\n  adrNumbering: ${value}\n`);

const stage = "/blueprint/stages";
const review = `${stage}/review`;
const gate = `${review}/gates/merge_approval/x-churn`;
const openOn = "            openOn: [approve]\n";
const answers = "            answers: [merge, revise]\n";
const mergeEdge = "            outcomes: [merge]\n";
const automation = "---\ntriggers:\n  - provider: github\n    event: issue\n";

const cases: Case[] = [
  // Rule 1: what is named exists.
  ["a missing check", inFactory("checks: [typecheck, test]", "checks: [typecheck, test, lint]"), "factory.yaml", `${stage}/implement/x-churn/checks/2`],
  ["a missing worker", inFactory("worker: planner", "worker: nobody"), "factory.yaml", `${stage}/plan/worker`],
  ["a missing runner", inFactory("runner: mac", "runner: linux"), "factory.yaml", "/workerDefaults/runner"],
  ["a missing prompt file", inFactory("file: stages/plan.md", "file: stages/none.md"), "factory.yaml", `${stage}/plan/prompt/file`],
  ["a missing guidance file", edit(planner, "x-churn:\n", "x-churn:\n  guidance: [NONE.md]\n"), "workers/planner/worker.md", "/x-churn/guidance/0"],
  ["guidance outside the repository", edit(planner, "x-churn:\n", "x-churn:\n  guidance: [a/../../x.md]\n"), "workers/planner/worker.md", "/x-churn/guidance/0"],
  ["absolute guidance", inFactory("  runner: mac\n", "  runner: mac\n  x-churn:\n    guidance: [/etc/hosts]\n"), "factory.yaml", "/workerDefaults/x-churn/guidance/0"],
  // Rule 2: outcomes, gates and edges.
  ["a word both opens the gate and answers it", inFactory(openOn, "            openOn: [approve, merge]\n"), "factory.yaml", `${gate}/openOn/1`],
  ["an outcome leads to the gate and an edge", inFactory(openOn, "            openOn: [approve, changes_requested]\n"), "factory.yaml", `${gate}/openOn/1`],
  ["an outcome leads to two edges", inFactory(mergeEdge, `${mergeEdge}        - stage: end\n          when: Never.\n          x-churn:\n            outcomes: [changes_requested]\n`), "factory.yaml", `${review}/to/2`],
  ["an answer leads to two edges", inFactory(mergeEdge, "            outcomes: [merge, revise]\n"), "factory.yaml", `${review}/to/1`],
  ["an answer leads nowhere", inFactory(answers, "            answers: [merge, revise, later]\n"), "factory.yaml", `${gate}/answers/2`],
  ["a plain to leaves a gate answer nowhere", inFactory("      to: implement\n", "      to: implement\n      gates:\n        ok:\n          prompt: Ok?\n          outputs: yes\n          x-churn: { openOn: [ready], answers: ['yes'] }\n"), "factory.yaml", `${stage}/plan/gates/ok/x-churn/answers/0`],
  ["a list edge without outcomes", inFactory("          x-churn:\n            outcomes: [merge]\n", ""), "factory.yaml", `${review}/to/1/x-churn/outcomes`],
  ["a gate without openOn", inFactory(openOn, ""), "factory.yaml", `${gate}/openOn`],
  // Rule 3: reserved words.
  ["needs_input as an outcome", inFactory("[changes_requested, revise]", "[changes_requested, revise, needs_input]"), "factory.yaml", `${review}/to/0/x-churn/outcomes/2`],
  ["failed as a gate outcome", inFactory(openOn, "            openOn: [approve, failed]\n"), "factory.yaml", `${gate}/openOn/1`],
  // Rule 4: manual merge.
  ["a plain to into merge", inFactory("      to: implement\n", "      to: merge\n"), "factory.yaml", `${stage}/plan/to`],
  ["a worker outcome into merge", inFactory(mergeEdge, "            outcomes: [merge, lgtm]\n"), "factory.yaml", `${review}/to/1/stage`],
  ["a start at merge", inFactory("    to: plan\n", "    to: merge\n"), "factory.yaml", "/blueprint/start/to"],
  // Rule 5: required checks run.
  ["a required check no stage runs", inFactory("checks: [typecheck, test]", "checks: [typecheck]"), "factory.yaml", "/x-churn/checks/test"],
  // Rule 6: foreman and merge stages.
  ["the foreman in a work stage", inFactory("worker: planner", "worker: foreman"), "factory.yaml", `${stage}/plan/worker`],
  ["a merge stage with checks", inFactory("        action: merge\n", "        action: merge\n        checks: [test]\n"), "factory.yaml", `${stage}/merge/x-churn/checks`],
  ["a merge stage with a gate", inFactory("      prompt: Merge the approved branch into main and remove its worktree.\n", "      prompt: Merge.\n      gates:\n        g:\n          prompt: Sure?\n          outputs: yes\n          x-churn: { openOn: [a], answers: [b] }\n"), "factory.yaml", `${stage}/merge/gates`],
  // Rule 7 (uniqueness is in user-config.test.ts) and the account's presence.
  ["a bad id", inFactory("id: churn\n", "id: Software-Factory\n"), "factory.yaml", "/x-churn/id"],
  ["no account", inFactory("  account: personal\n", ""), "factory.yaml", "/x-churn/account"],
  // ADR numbering.
  ["ADR numbering with a missing key", numbering("{ directory: docs/adr }"), "factory.yaml", "/x-churn/adrNumbering/filenamePattern"],
  ["ADR numbering with an unknown key", numbering("{ directory: docs/adr, filenamePattern: '(1)', width: 4 }"), "factory.yaml", "/x-churn/adrNumbering/width"],
  ...["/docs/adr", "docs/adr/", "../adr"].map((directory): Case => [
    `the ADR directory ${directory}`,
    numbering(`{ directory: ${directory}, filenamePattern: '(1)' }`),
    "factory.yaml",
    "/x-churn/adrNumbering/directory",
  ]),
  ...["(", "\\d+", "(\\d+)-(.+)"].map((pattern): Case => [
    `the ADR filename pattern ${pattern}`,
    numbering(`{ directory: docs/adr, filenamePattern: '${pattern}' }`),
    "factory.yaml",
    "/x-churn/adrNumbering/filenamePattern",
  ]),
  // Generated paths.
  ["generated paths that are no list", inFactory("  id: churn\n", "  id: churn\n  generatedPaths: dist\n"), "factory.yaml", "/x-churn/generatedPaths"],
  ["a generated path that is no text", inFactory("  id: churn\n", "  id: churn\n  generatedPaths: [3]\n"), "factory.yaml", "/x-churn/generatedPaths/0"],
  // The curator (ADR 0032).
  ["a curator on claude-code", withCurator("type: pi", "type: claude-code"), "workers/curator/worker.md", "/harness/type"],
  ["a curator that inherits claude-code", withCurator("  type: pi\n", ""), "workers/curator/worker.md", "/harness/type"],
  ["a curator with a workerRole", withCurator("harness:", "workerRole: triage\nharness:"), "workers/curator/worker.md", "/workerRole"],
  ["the curator in a work stage", (files) => inFactory("worker: planner", "worker: curator")(addCurator(files)), "factory.yaml", `${stage}/plan/worker`],
  ["the curator in a merge stage", (files) => inFactory("worker: foreman\n      prompt:", "worker: curator\n      prompt:")(addCurator(files)), "factory.yaml", `${stage}/merge/worker`],
  // The lead (ADR 0037).
  ["a lead on claude-code", withLead("type: pi", "type: claude-code"), "workers/lead/worker.md", "/harness/type"],
  ["a lead that inherits claude-code", withLead("  type: pi\n", ""), "workers/lead/worker.md", "/harness/type"],
  ["a lead with a workerRole", withLead("harness:", "workerRole: triage\nharness:"), "workers/lead/worker.md", "/workerRole"],
  ["the lead in a work stage", (files) => inFactory("worker: planner", "worker: lead")(addLead(files)), "factory.yaml", `${stage}/plan/worker`],
  ["the lead in a merge stage", (files) => inFactory("worker: foreman\n      prompt:", "worker: lead\n      prompt:")(addLead(files)), "factory.yaml", `${stage}/merge/worker`],
  // The driver.
  ["a driver with no model", withDriver("  model: a/b\n", ""), "workers/driver/worker.md", "/harness/model"],
  ["a driver with a null model", withDriver("model: a/b", "model: null"), "workers/driver/worker.md", "/harness/model"],
  ["a driver with an empty model", withDriver("model: a/b", "model: ''"), "workers/driver/worker.md", "/harness/model"],
  ["a driver on claude-code", withDriver("type: pi", "type: claude-code"), "workers/driver/worker.md", "/harness/type"],
  ["a driver that inherits claude-code", withDriver("  type: pi\n", ""), "workers/driver/worker.md", "/harness/type"],
  ["a driver with a workerRole", withDriver("harness:", "workerRole: triage\nharness:"), "workers/driver/worker.md", "/workerRole"],
  ["the driver in a work stage", (files) => inFactory("worker: planner", "worker: driver")(addDriver(files)), "factory.yaml", `${stage}/plan/worker`],
  ["the driver in a merge stage", (files) => inFactory("worker: foreman\n      prompt:", "worker: driver\n      prompt:")(addDriver(files)), "factory.yaml", `${stage}/merge/worker`],
  // The spec's own rules.
  ["two foremen", edit(planner, "workerRole: spec", "workerRole: foreman"), "factory.yaml", ""],
  ["a blueprint worker that is not the foreman", inFactory("  worker: foreman\n  start:", "  worker: planner\n  start:"), "factory.yaml", "/blueprint/worker"],
  ["an edge to a missing stage", inFactory("      to: implement\n", "      to: nowhere\n"), "factory.yaml", `${stage}/plan/to`],
  ["a start at a missing stage", inFactory("    to: plan\n", "    to: nowhere\n"), "factory.yaml", "/blueprint/start/to"],
  ["no way to the end", inFactory("      to: implement\n", "      to: plan\n"), "factory.yaml", "/blueprint/start/to"],
  ["spawnableBy with a blueprint", edit(planner, "workerRole: spec", "workerRole: spec\nspawnableBy: []"), "workers/planner/worker.md", "/spawnableBy"],
  ["an unlisted benchmark task", edit(suite, "tasks: [wt-remove-missing-branch]", "tasks: []"), "benchmarks/core/tasks/wt-remove-missing-branch.yaml", ""],
  ["a listed task with no file", edit(suite, "tasks: [wt-remove-missing-branch]", "tasks: [wt-remove-missing-branch, gone]"), "benchmarks/core/suite.yaml", "/tasks/1"],
  ["a benchmark of a missing worker", edit(suite, "name: sonnet\n    workers:\n      - worker: implementer", "name: sonnet\n    workers:\n      - worker: nobody"), "benchmarks/core/suite.yaml", "/configurations/0/workers/0/worker"],
  ["a task with no commit", edit(task, `startingRepoRefs:\n  - github.com:SocialSystemsLabs/churn@${"0".repeat(40)}\n`, ""), "benchmarks/core/tasks/wt-remove-missing-branch.yaml", "/startingRepoRefs"],
  ["an automation for a missing worker", add(".factory/automations/a/automation.md", `${automation}worker: nobody\n---\nDo it.\n`), "automations/a/automation.md", "/worker"],
  // Schemas and file form.
  ["an unknown decision kind", inFactory("  id: churn\n", "  id: churn\n  curator: { mustAsk: [public_name, naming] }\n"), "factory.yaml", "/x-churn/curator/mustAsk/1"],
  ["an invalid public name expression", inFactory("  id: churn\n", "  id: churn\n  curator: { publicNames: ['ok', '('] }\n"), "factory.yaml", "/x-churn/curator/publicNames/1"],
  ["an unknown x-churn key", inFactory("  id: churn\n", "  id: churn\n  colour: red\n"), "factory.yaml", "/x-churn/colour"],
  ["a side in x-churn", inFactory("  id: churn\n", "  id: churn\n  side: work\n"), "factory.yaml", "/x-churn/side"],
  ["a pi sign-in directory in x-churn", inFactory("  id: churn\n", "  id: churn\n  piSignInDir: ~/pi\n"), "factory.yaml", "/x-churn/piSignInDir"],
  ["x-churn where nothing reads it",inFactory("  start:\n    to: plan\n", "  start:\n    to: plan\n    x-churn: { a: 1 }\n"), "factory.yaml", "/blueprint/start/x-churn"],
  ["an account on a worker", edit(planner, "x-churn:\n", "x-churn:\n  account: work\n"), "workers/planner/worker.md", "/x-churn/account"],
  ["an unknown spec key", inFactory("name: churn\ndescription", "colour: red\nname: churn\ndescription"), "factory.yaml", "/colour"],
  ["a duplicate YAML key", inFactory("  id: churn\n", "  id: churn\n  id: other\n"), "factory.yaml", ""],
  ["a duplicate frontmatter key", edit(planner, "workerRole: spec", "workerRole: spec\nworkerRole: spec"), "workers/planner/worker.md", ""],
  ["a worker without frontmatter", add(".factory/workers/x/worker.md", "Just text.\n"), "workers/x/worker.md", ""],
  ["no factory.yaml", (files) => Object.fromEntries(Object.entries(files).filter(([p]) => p !== factory)), "factory.yaml", ""],
  // Unsupported features (ADR 0004).
  // Hooks (ADR 0029).
  ["another hook format", withSource("{ format: cursor, path: .factory/hooks/a }"), "workers/planner/worker.md", "/hooks/0/format"],
  ["an absolute hook path", withSource("{ format: claude-code, path: /etc }"), "workers/planner/worker.md", "/hooks/0/path"],
  ["a hook path outside the repository", withSource("{ format: claude-code, path: a/../../x }"), "workers/planner/worker.md", "/hooks/0/path"],
  ["a hook folder without hooks.json", withSource("{ format: claude-code, path: .factory/hooks/b }"), "workers/planner/worker.md", "/hooks/0/path"],
  ["hooks.json that is not JSON", withSource(source, "{"), "hooks/a/hooks.json", ""],
  ["hooks.json without hooks", withSource(source, "{}"), "hooks/a/hooks.json", "/hooks"],
  ["a hook that is not a command", withSource(source, hooksFile({ Stop: [{ hooks: [{ ...command, type: "prompt" }] }] })), "hooks/a/hooks.json", "/hooks/Stop/0/hooks/0/type"],
  ["an unknown key in hooks.json", withSource(source, hooksFile({ Stop: [{ hooks: [{ ...command, async: true }] }] })), "hooks/a/hooks.json", "/hooks/Stop/0/hooks/0/async"],
  ["a strict hook source", withFlag("strict: true"), "workers/planner/worker.md", "/hooks/0/strict"],
  ["onAsk fail_run", withFlag("onAsk: fail_run"), "workers/planner/worker.md", "/hooks/0/onAsk"],
  ["a hook source in a repository", withFlag("repository: { owner: a, name: b }"), "workers/planner/worker.md", "/hooks/0/repository"],
  ["allowDeferred", withFlag("allowDeferred: false"), "workers/planner/worker.md", "/hooks/0/allowDeferred"],
  ["an unsupported default hook source", inFactory("  runner: mac\n", "  runner: mac\n  hooks: [{ format: cursor, path: h }]\n"), "factory.yaml", "/workerDefaults/hooks/0/format"],
  ["an unsupported factory hook source", inFactory("workerDefaults:\n", "hooks: [{ format: cursor, path: h }]\nworkerDefaults:\n"), "factory.yaml", "/hooks/0/format"],
  ["hooks on a role that is not claude-code", (files) => withSource(source)(replace(files, planner, "  model: opus\n", "  type: codex\n  model: gpt\n")), "workers/planner/worker.md", "/hooks"],
  ["networkPolicy on the factory", inFactory("workerDefaults:\n", "networkPolicy: {}\nworkerDefaults:\n"), "factory.yaml", "/networkPolicy"],
  ["networkPolicy on a worker", edit(planner, "workerRole: spec", "workerRole: spec\nnetworkPolicy: {}"), "workers/planner/worker.md", "/networkPolicy"],
  ["an import file", add(".factory/imports/team.yaml", "source: a/b\n"), "imports/team.yaml", ""],
  ["an import override", add(".factory/workers/@team/x/worker.md", "---\n---\n"), "workers/@team/x/worker.md", ""],
  ["factory extends", inFactory("workerDefaults:\n", "extends: team/base\nworkerDefaults:\n"), "factory.yaml", "/extends"],
  ["worker extends", edit(planner, "workerRole: spec", "workerRole: spec\nextends: team/base"), "workers/planner/worker.md", "/extends"],
  ["runner extends", edit(runner, "description:", "extends: team/base\ndescription:"), "runners/mac.yaml", "/extends"],
  ["blueprint extends", inFactory("blueprint:\n  worker: foreman\n  start:\n    to: plan\n  stages:\n", "blueprint:\n  extends: team/flow\nx-rest:\n  stages:\n"), "factory.yaml", "/blueprint/extends"],
  ["stage extends", inFactory("    plan:\n      worker: planner\n", "    other:\n      extends: team/flow\n      to: end\n    plan:\n      worker: planner\n"), "factory.yaml", `${stage}/other/extends`],
  ["cloudProviders", inFactory("workerDefaults:\n", "cloudProviders: {}\nworkerDefaults:\n"), "factory.yaml", "/cloudProviders"],
  ["requiredRepos", edit(planner, "workerRole: spec", "workerRole: spec\nrequiredRepos: []"), "workers/planner/worker.md", "/requiredRepos"],
  ["a nested scope", inFactory("    plan:\n      worker: planner\n", "    group:\n      worker: planner\n      start: { to: inner }\n      stages:\n        inner: { worker: planner, prompt: x, to: end }\n      to: end\n    plan:\n      worker: planner\n"), "factory.yaml", `${stage}/group/stages`],
  ["two repositories", inFactory("    name: churn\n", "    name: churn\n  - { owner: a, name: b }\n"), "factory.yaml", "/repositories"],
  ["two gates", inFactory("      to:\n        - stage: implement", "        second: { prompt: p, outputs: o, x-churn: { openOn: [a], answers: [b] } }\n      to:\n        - stage: implement"), "factory.yaml", `${review}/gates`],
  ["a linux runner", edit(runner, "os: macos\n  arch: aarch64\n", "os: linux\n  linux: { dockerImage: node }\n"), "runners/mac.yaml", "/platform/os"],
  ["a windows runner", edit(runner, "os: macos", "os: windows"), "runners/mac.yaml", "/platform/os"],
  ["another architecture", edit(runner, "arch: aarch64", `arch: ${process.arch === "arm64" ? "x86_64" : "aarch64"}`), "runners/mac.yaml", "/platform/arch"],
  ["computerUse", edit(runner, "description:", "capabilities: { computerUse: true }\ndescription:"), "runners/mac.yaml", "/capabilities/computerUse"],
  ["pi on a role that is not the foreman", edit(planner, "  model: opus\n", "  type: pi\n  model: a/b\n"), "workers/planner/worker.md", "/harness/type"],
  ["another harness", edit(planner, "  model: opus\n", "  type: other\n  model: gpt\n"), "workers/planner/worker.md", "/harness/type"],
  ["another model on a Codex role", edit(planner, "  model: opus\n", "  type: codex\n  model: gpt-6.1-terra\n"), "workers/planner/worker.md", "/harness/model"],
  ["Codex on the foreman", edit(".factory/workers/foreman/worker.md", "workerRole: foreman\n", "workerRole: foreman\nharness:\n  type: codex\n  model: gpt-6.2-sol\n"), "workers/foreman/worker.md", "/harness/type"],
  ["Codex on a custom role", add(".factory/workers/other/worker.md", "---\ndescription: Other.\nharness:\n  type: codex\n  model: gpt-6.2-sol\n---\nDo it.\n"), "workers/other/worker.md", "/harness/type"],
  ["unlisted auto on a Codex role", (files) => replace(edit(planner, "  model: opus\n", "  type: codex\n  model: gpt-6.2-sol\n")(files), planner, "unlisted: deny", "unlisted: auto"), "workers/planner/worker.md", "/x-churn/permissions/unlisted"],
  ["an MCP server on a Codex role", (files) => replace(edit(planner, "  model: opus\n", "  type: codex\n  model: gpt-6.2-sol\n")(files), planner, "x-churn:\n", "mcpServers: { docs: { command: docs } }\nx-churn:\n"), "workers/planner/worker.md", "/mcpServers"],
  ["a model router", edit(planner, "  model: opus\n", "  model: router:a/b\n"), "workers/planner/worker.md", "/harness/model"],
  ["harness auth from a secret", edit(planner, "  model: opus\n", "  model: opus\n  auth: { source: secret, secretName: k }\n"), "workers/planner/worker.md", "/harness/auth"],
  ...["2h", "5", "null", "5M"].map((value): Case => [
    `promptCacheTtl ${value}`,
    edit(planner, "x-churn:\n", `x-churn:\n  promptCacheTtl: ${value}\n`),
    "workers/planner/worker.md",
    "/x-churn/promptCacheTtl",
  ]),
  ["a bad promptCacheTtl in workerDefaults", inFactory("  runner: mac\n", "  runner: mac\n  x-churn:\n    promptCacheTtl: 2h\n"), "factory.yaml", "/workerDefaults/x-churn/promptCacheTtl"],
];

for (const [name, change, file, path] of cases) {
  test(`fails: ${name}`, async () => {
    const result = await load(change(example));
    assert.equal(result.ok, false);
    assert.ok(
      result.problems.some((p) => p.level === "error" && p.file === file && p.path === path),
      `no error at ${file} ${path}: ${JSON.stringify(result.problems, null, 2)}`,
    );
  });
}

test("spec, implement, review and verify roles load on Codex with the model of their kind", async () => {
  const codex = (model: string) => `  type: codex\n  model: ${model}\n`;
  let files = replace(example, planner, "  model: opus\n", codex("gpt-6.2-sol"));
  files = replace(files, ".factory/workers/reviewer/worker.md", "  model: opus\n", codex("gpt-6.2-sol"));
  files = replace(files, ".factory/workers/implementer/worker.md", "workerRole: implement\n", `workerRole: implement\nharness:\n${codex("gpt-6.1-terra")}`);
  files[".factory/workers/verifier/worker.md"] = `---\ndescription: Verifies.\nworkerRole: verify\nharness:\n${codex("gpt-6.1-terra")}---\nVerify.\n`;
  const { roles } = await definitionOf(files);
  assert.deepEqual(
    ["planner", "reviewer", "implementer", "verifier"].map((name) => [roles[name]!.harness.type, roles[name]!.harness.model]),
    [["codex", "gpt-6.2-sol"], ["codex", "gpt-6.2-sol"], ["codex", "gpt-6.1-terra"], ["codex", "gpt-6.1-terra"]],
  );
});

const alternate = (model: string, effort = "") =>
  `x-churn:\n  alternateHarness: { type: codex, model: ${model}${effort && `, effort: ${effort}`} }\n`;
const workerFile = (name: string) => `.factory/workers/${name}/worker.md`;
const addWorker = (name: string, kind: string, keys: string) =>
  add(workerFile(name), `---\ndescription: ${name}.\nworkerRole: ${kind}\n${keys}---\nDo it.\n`);
const alternatePlanner = edit(planner, "x-churn:\n", alternate("gpt-6.2-sol", "high"));
const plannerAt = "/x-churn/alternateHarness";

test("the five switchable roles load their alternate harness with its model and effort", async () => {
  let files = alternatePlanner(example);
  files = replace(files, workerFile("reviewer"), "x-churn:\n", alternate("gpt-6.2-sol", "ultra"));
  files = replace(files, workerFile("implementer"), "x-churn:\n", alternate("gpt-6.1-terra", "low"));
  files = addWorker("integration", "implement", alternate("gpt-6.1-terra", "max"))(files);
  files = addWorker("tester-fixer", "verify", alternate("gpt-6.1-terra"))(files);
  const { roles } = await definitionOf(files);
  assert.deepEqual(
    ["planner", "reviewer", "implementer", "integration", "tester-fixer"].map((name) => roles[name]!.alternateHarness),
    [
      { type: "codex", model: "gpt-6.2-sol", effort: "high" },
      { type: "codex", model: "gpt-6.2-sol", effort: "ultra" },
      { type: "codex", model: "gpt-6.1-terra", effort: "low" },
      { type: "codex", model: "gpt-6.1-terra", effort: "max" },
      { type: "codex", model: "gpt-6.1-terra" },
    ],
  );
  assert.equal(roles.planner!.harness.type, "claude-code");
});

test("a role keeps the names of Claude Code's reading tools beside its alternate harness", async () => {
  const { roles } = await definitionOf(alternatePlanner(example));
  assert.ok(roles.planner!.alternateHarness);
  assert.deepEqual(roles.planner!.permissions.allow.slice(0, 3), ["Read", "Grep", "Glob"]);
});

test("an alternate harness changes the hash, and a role without one gains no key", async () => {
  const unset = await load(example);
  const opted = await load(alternatePlanner(example));
  const other = await load(edit(planner, "x-churn:\n", alternate("gpt-6.2-sol", "low"))(example));
  assert.ok(unset.ok && opted.ok && other.ok);
  assert.notEqual(opted.hash, unset.hash);
  assert.notEqual(other.hash, opted.hash);
  assert.equal(Object.hasOwn(unset.definition.roles.planner!, "alternateHarness"), false);
  assert.equal(Object.hasOwn(opted.definition.roles.reviewer!, "alternateHarness"), false);
});

const alternateCases: Case[] = [
  ["an architect", addWorker("architect", "spec", alternate("gpt-6.2-sol")), "workers/architect/worker.md", plannerAt],
  ["a planner of another kind", (files) => edit(planner, "workerRole: spec", "workerRole: review")(alternatePlanner(files)), "workers/planner/worker.md", plannerAt],
  ["a primary on Codex", (files) => edit(planner, "  model: opus\n", "  type: codex\n  model: gpt-6.2-sol\n")(alternatePlanner(files)), "workers/planner/worker.md", plannerAt],
  ["another type", (files) => edit(planner, "type: codex", "type: claude-code")(alternatePlanner(files)), "workers/planner/worker.md", `${plannerAt}/type`],
  ["another model", edit(planner, "x-churn:\n", alternate("gpt-6.1-terra")), "workers/planner/worker.md", `${plannerAt}/model`],
  ["another effort", edit(planner, "x-churn:\n", alternate("gpt-6.2-sol", "minimal")), "workers/planner/worker.md", `${plannerAt}/effort`],
  ["another key", (files) => edit(planner, "type: codex", "auth: x, type: codex")(alternatePlanner(files)), "workers/planner/worker.md", `${plannerAt}/auth`],
  ["hooks", (files) => withSource(source)(alternatePlanner(files)), "workers/planner/worker.md", plannerAt],
  ["an MCP server", (files) => edit(planner, "x-churn:\n", "mcpServers: { docs: { command: docs } }\nx-churn:\n")(alternatePlanner(files)), "workers/planner/worker.md", plannerAt],
  ["unlisted auto", (files) => edit(planner, "unlisted: deny", "unlisted: auto")(alternatePlanner(files)), "workers/planner/worker.md", plannerAt],
  ["workerDefaults", inFactory("  runner: mac\n", "  runner: mac\n  x-churn:\n    alternateHarness: { type: codex, model: gpt-6.2-sol }\n"), "factory.yaml", "/workerDefaults/x-churn/alternateHarness"],
];

for (const [name, change, file, path] of alternateCases) {
  test(`fails: an alternate harness with ${name}`, async () => {
    const result = await load(change(example));
    assert.equal(result.ok, false);
    assert.ok(
      result.problems.some((p) => p.level === "error" && p.file === file && p.path === path),
      `no error at ${file} ${path}: ${JSON.stringify(result.problems, null, 2)}`,
    );
  });
}

test("an alternate harness of a kind that never runs on Codex has one error, which names no model", async () => {
  const result = await load(addWorker("helper", "custom", alternate("gpt-6.1-terra"))(example));
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.filter((p) => p.level === "error").map(({ file, path }) => [file, path]),
    [["workers/helper/worker.md", plannerAt]],
  );
});

test("a worker's hooks replace workerDefaults.hooks, and the factory's are added after", async () => {
  const at = (name: string) => `[{ format: claude-code, path: h/${name}, strict: false, onAsk: deny }]`;
  let files = replace(example, factory, "workerDefaults:\n", `hooks: ${at("factory")}\nworkerDefaults:\n`);
  files = replace(files, factory, "  runner: mac\n", `  runner: mac\n  hooks: ${at("default")}\n`);
  files = replace(files, planner, "workerRole: spec", `workerRole: spec\nhooks: ${at("worker")}`);
  files = replace(files, ".factory/workers/reviewer/worker.md", "workerRole: review", "workerRole: review\nhooks: []");
  // The example's foreman is a claude-code role, so it may take the factory's source.
  for (const name of ["factory", "default", "worker"]) files[`h/${name}/hooks.json`] = hooksFile({ [name]: [] });
  const d = await definitionOf(files);
  const paths = (role: string) => d.roles[role]!.hooks.map((h) => h.path);
  assert.deepEqual(paths("implementer"), ["h/default", "h/factory"]);
  assert.deepEqual(paths("planner"), ["h/worker", "h/factory"]);
  assert.deepEqual(paths("reviewer"), ["h/factory"]);
  assert.deepEqual(d.roles.planner!.hooks[0], { format: "claude-code", path: "h/worker", events: { worker: [] } });
});

test("inactive features warn and still load", async () => {
  const result = await load({
    ...replace(example, factory, "workerDefaults:\n", "integrations: [{ type: slack }]\nworkerDefaults:\n"),
    ".factory/automations/a/automation.md": `${automation}---\nDo it.\n`,
    ".factory/webhooks/w.yaml": "secretName: s\n",
    ".factory/scorers/s/scorer.md":
      "---\nname: s\nworkers: [planner]\nlabels: [{ value: good, score: 1 }, { value: bad, score: 0 }]\npassingScore: 1\n---\nRubric.\n",
  });
  assert.ok(result.ok, JSON.stringify(result.problems, null, 2));
  assert.deepEqual(
    result.problems.map((p) => [p.level, p.file, p.path]),
    [
      ["warning", "automations/a/automation.md", ""],
      ["warning", "factory.yaml", "/integrations"],
      ["warning", "scorers/s/scorer.md", ""],
      ["warning", "webhooks/w.yaml", ""],
    ],
  );
});

test("warns about unlisted root guidance, an @ import, and a pre-merge hook", async () => {
  const files = {
    ...example,
    "CLAUDE.md": "x",
    "AGENTS.md": "See @docs/rules.md first.\n",
    ".config/wt.toml": '# pre-merge = "no"\n[pre-merge]\ntest = "npm test"\n',
  };
  const unlisted = await load(files);
  assert.ok(unlisted.ok);
  assert.deepEqual(unlisted.problems.map((p) => p.file), ["../CLAUDE.md", "../AGENTS.md", "../.config/wt.toml"]);

  const listed = await load(replace(files, planner, "x-churn:\n", "x-churn:\n  guidance: [AGENTS.md, CLAUDE.md]\n"));
  assert.deepEqual(listed.problems.map((p) => p.file), ["../AGENTS.md", "../.config/wt.toml"]);
});

test("an @ inside code or a commented hook does not warn", async () => {
  const result = await load({
    ...replace(example, planner, "x-churn:\n", "x-churn:\n  guidance: [AGENTS.md]\n"),
    "AGENTS.md": "Use `@churn/contracts`.\n```\n@a/b.md\n```\nMail a@b.com.\n",
    ".config/wt.toml": '# pre-merge = "no"\n[post-start]\ndeps = "npm ci"\n',
  });
  assert.deepEqual(result.problems, []);
});

test("the hash ignores key order and comments, and follows guidance", async () => {
  const files = { ...replace(example, planner, "x-churn:\n", "x-churn:\n  guidance: [AGENTS.md]\n"), "AGENTS.md": "one" };
  const hash = async (f: Files) => {
    const result = await load(f);
    assert.ok(result.ok);
    return result.hash;
  };
  const before = await hash(files);
  const reordered = replace(
    replace(files, factory, "    workers: 3\n    attempts: 3\n", "    attempts: 3 # c\n    workers: 3\n"),
    runner,
    "description: The owner's Mac.\n",
    "# a comment\ndescription: The owner's Mac.\n",
  );
  assert.equal(await hash(reordered), before);
  assert.notEqual(await hash({ ...files, "AGENTS.md": "two" }), before);
});

const addCheck = (name: string, keys: string) =>
  replace(example, factory, "  checks:\n", `  checks:\n    "${name}": { run: "true", required: false${keys} }\n`);
const runFiles = ", runFiles: { run: node --test, files: 'test/*.ts' }";

test("a check may declare workerDefault and runFiles, and one without them gains no keys", async () => {
  const d = await definitionOf(addCheck("unit", `, workerDefault: false${runFiles}`));
  assert.deepEqual(d.checks.unit, {
    run: "true",
    timeoutMinutes: 15,
    required: false,
    workerDefault: false,
    runFiles: { run: "node --test", files: "test/*.ts" },
  });
  assert.deepEqual(Object.keys(d.checks.test!), ["run", "timeoutMinutes", "required"]);
  // The separator is reserved only for a check that records passes of files.
  await definitionOf(addCheck("a -- b", ""));
});

test("a bad workerDefault or runFiles is rejected", async () => {
  for (const [name, keys] of [
    ["unit", ", workerDefault: 'yes'"],
    ["unit", ", runFiles: node --test"],
    ["unit", ", runFiles: { files: a }"],
    ["unit", ", runFiles: { run: a }"],
    ["unit", ", runFiles: { run: ' ', files: a }"],
    ["unit", ", runFiles: { run: a, files: ' ' }"],
    ["unit", ", runFiles: { run: a, files: b, cwd: c }"],
    ["a -- b", runFiles],
  ] as const) {
    const result = await load(addCheck(name, keys));
    assert.equal(result.ok, false, keys);
    assert.ok(result.problems.every((p) => p.path.startsWith(`/x-churn/checks/${name}`)), JSON.stringify(result.problems));
  }
});

test("a factory-wide check and a lane check keep their inherited names in order", async () => {
  // The factory-wide check goes first, because each lane adds a `checks:` of its own.
  const wide = addCheck("unit", ", inheritEnv: [NPM_TOKEN, CI]");
  const lane = replace(wide, factory, "\nblueprint:\n", `${lanes}\nblueprint:\n`);
  const d = await definitionOf(replace(lane, factory, 'links: { run: "true" }', 'links: { run: "true", inheritEnv: [b, _A1] }'));
  assert.deepEqual(d.checks.unit!.inheritEnv, ["NPM_TOKEN", "CI"]);
  assert.deepEqual(d.lanes!.docs!.checks.links!.inheritEnv, ["b", "_A1"]);
  assert.equal(Object.hasOwn(d.checks.test!, "inheritEnv"), false);
});

test("a bad inheritEnv is rejected", async () => {
  for (const value of ["PATH", "{ A: b }", "['A=b']", "['1A']", "['A-B']", "['']", "[1]"]) {
    const result = await load(addCheck("unit", `, inheritEnv: ${value}`));
    assert.equal(result.ok, false, value);
    assert.ok(result.problems.every((p) => p.path.startsWith("/x-churn/checks/unit")), JSON.stringify(result.problems));
  }
});

test("a check named like a setup command is rejected", async () => {
  const result = await load(replace(example, factory, "  checks:\n", "  checks:\n    setup-1: { run: \"true\", required: false }\n"));
  assert.equal(result.ok, false);
  assert.match(result.problems.map((p) => p.message).join(), /"setup-1" is kept for setup commands/);
});

test("the curator's rules load, and each has its own default", async () => {
  const rules = async (curator: string) =>
    (await definitionOf(replace(example, factory, "  id: churn\n", `  id: churn\n  curator: ${curator}\n`))).curator;
  const mustAsk = ["public_name", "breaking"];
  assert.deepEqual((await definitionOf(example)).curator, { mustAsk, publicNames: [] });
  assert.deepEqual(await rules("{ mustAsk: [behavior, placement, internal], publicNames: ['ERR_[A-Z_]+'] }"), {
    mustAsk: ["behavior", "placement", "internal"],
    publicNames: ["ERR_[A-Z_]+"],
  });
  assert.deepEqual(await rules("{ publicNames: ['ERR_[A-Z_]+'] }"), { mustAsk, publicNames: ["ERR_[A-Z_]+"] });
  assert.deepEqual(await rules("{ mustAsk: [] }"), { mustAsk: [], publicNames: [] });
});

test("ADR numbering loads as written, and a factory without it gains no key", async () => {
  const d = await definitionOf(numbering("{ directory: docs/adr, filenamePattern: '^(\\d{4})-.+\\.md$' }")(example));
  assert.deepEqual(d.adrNumbering, { directory: "docs/adr", filenamePattern: "^(\\d{4})-.+\\.md$" });
  assert.equal(Object.hasOwn(await definitionOf(example), "adrNumbering"), false);
});

test("generated paths load as written, and a factory without them gains no key", async () => {
  const d = await definitionOf(inFactory("  id: churn\n", "  id: churn\n  generatedPaths: ['dist/**', '*.gen.ts']\n")(example));
  assert.deepEqual(d.generatedPaths, ["dist/**", "*.gen.ts"]);
  assert.equal(Object.hasOwn(await definitionOf(example), "generatedPaths"), false);
});

test("a role's promptCacheTtl loads and changes the hash, and a role without it gains no key", async () => {
  const unset = await load(example);
  const opted = await load(replace(example, planner, "x-churn:\n", "x-churn:\n  promptCacheTtl: 5m\n"));
  assert.ok(unset.ok && opted.ok);
  assert.deepEqual(opted.problems, []);
  assert.equal(opted.definition.roles.planner!.promptCacheTtl, "5m");
  assert.equal(Object.hasOwn(unset.definition.roles.planner!, "promptCacheTtl"), false);
  assert.notEqual(opted.hash, unset.hash);
});

const cacheDefault = inFactory("  runner: mac\n", "  runner: mac\n  x-churn:\n    promptCacheTtl: 5m\n");

test("the default promptCacheTtl reaches a role without its own, and a role's own wins", async () => {
  const result = await load(replace(cacheDefault(example), planner, "x-churn:\n", "x-churn:\n  promptCacheTtl: 1h\n"));
  assert.ok(result.ok, JSON.stringify(result.problems, null, 2));
  assert.deepEqual(result.problems, []);
  assert.equal(result.definition.roles.planner!.promptCacheTtl, "1h");
  assert.equal(result.definition.roles.reviewer!.promptCacheTtl, "5m");
});

test("a pi role neither inherits the default promptCacheTtl nor warns about it", async () => {
  const result = await load(addCurator(cacheDefault(example)));
  assert.ok(result.ok, JSON.stringify(result.problems, null, 2));
  assert.deepEqual(result.problems, []);
  assert.equal(result.definition.roles.implementer!.promptCacheTtl, "5m");
  assert.equal(Object.hasOwn(result.definition.roles.curator!, "promptCacheTtl"), false);
});

test("promptCacheTtl declared on another harness warns, and the role keeps it", async () => {
  const foreman = ".factory/workers/foreman/worker.md";
  const keys = "harness:\n  type: pi\n  model: a/b\nx-churn:\n  promptCacheTtl: 5m\n";
  const result = await load(replace(example, foreman, "workerRole: foreman\n", `workerRole: foreman\n${keys}`));
  assert.ok(result.ok, JSON.stringify(result.problems, null, 2));
  assert.deepEqual(
    result.problems.map((p) => [p.level, p.file, p.path]),
    [["warning", "workers/foreman/worker.md", "/x-churn/promptCacheTtl"]],
  );
  assert.equal(result.definition.roles.foreman!.promptCacheTtl, "5m");
});

test("a curator on pi loads", async () => {
  const role = (await definitionOf(addCurator(example))).roles.curator!;
  assert.equal(role.kind, "curator");
  assert.deepEqual(role.harness, { type: "pi", model: "a/b", effort: "high" });
});

test("a lead on pi loads", async () => {
  const role = (await definitionOf(addLead(example))).roles.lead!;
  assert.equal(role.kind, "lead");
  assert.deepEqual(role.harness, { type: "pi", model: "a/b", effort: "high" });
});

test("a driver on pi loads", async () => {
  const role = (await definitionOf(addDriver(example))).roles.driver!;
  assert.equal(role.kind, "driver");
  assert.deepEqual(role.harness, { type: "pi", model: "a/b", effort: "high" });
});

test("a driver does not inherit a model from workerDefaults", async () => {
  const result = await load(piDefaults(withDriver("  model: a/b\n", "")(example)));
  const problem = result.problems.find((p) => p.file === "workers/driver/worker.md" && p.path === "/harness/model");
  assert.match(problem?.message ?? "", /the driver's own worker\.md must name the model/);
});

const implementer = ".factory/workers/implementer/worker.md";

test("a role's denied permissions load unchanged", async () => {
  const deny = ["Read(.env*)", "Read(**/*.pem)"];
  const d = await definitionOf(
    replace(example, implementer, 'deny: ["Bash(npm publish *)"]', `deny: ${JSON.stringify(deny)}`),
  );
  assert.deepEqual(d.roles.implementer!.permissions.deny, deny);
});

test("a role's limits default to 60 minutes and no diff limit", async () => {
  const defaults = await definitionOf(example);
  assert.deepEqual(defaults.roles.implementer!.limits, { minutes: 60 });
  const own = await definitionOf(replace(example, implementer, "x-churn:\n", "x-churn:\n  limits: { minutes: 0.5, diffLines: 400 }\n"));
  assert.deepEqual(own.roles.implementer!.limits, { minutes: 0.5, diffLines: 400 });
  assert.deepEqual(own.roles.planner!.limits, { minutes: 60 });
});

const lanes = `  lanes:
    docs:
      goal: Change the documents.
      checks:
        links: { run: "true" }
      blueprint:
        worker: foreman
        start: { to: write }
        stages:
          write:
            worker: implementer
            prompt: Write the documents.
            x-churn: { checks: [typecheck, links] }
            to: end
    hotfix:
      goal: Fix an urgent bug.
      checks:
        smoke: { run: "true" }
      blueprint:
        worker: foreman
        start: { to: fix }
        stages:
          fix:
            worker: implementer
            prompt: Fix the bug.
            x-churn: { checks: [smoke] }
            to: end
`;
const withLanes = replace(example, factory, "\nblueprint:\n", `${lanes}\nblueprint:\n`);
const inLanes = (from: string, to: string) => replace(withLanes, factory, from, to);
const docs = "/x-churn/lanes/docs";
const write = `${docs}/blueprint/stages/write`;

test("two lanes that share one role load, with checks in effective order", async () => {
  const d = await definitionOf(withLanes);
  assert.deepEqual(Object.keys(d.lanes!), ["docs", "hotfix"]);
  assert.equal(d.lanes!.docs!.goal, "Change the documents.");
  assert.equal(d.lanes!.docs!.start, "write");
  assert.equal(d.lanes!.docs!.stages.write!.role, "implementer");
  assert.equal(d.lanes!.hotfix!.stages.fix!.role, "implementer");
  assert.deepEqual(Object.keys(d.lanes!.docs!.checks), ["typecheck", "test", "links"]);
  assert.deepEqual(Object.keys(d.lanes!.hotfix!.checks), ["typecheck", "test", "smoke"]);
  assert.deepEqual(Object.keys(d.checks), ["typecheck", "test"]);
  assert.equal(d.start, "plan");
});

const laneCases: [name: string, from: string, to: string, path: string][] = [
  ["an unknown stage", "[typecheck, links] }\n            to: end", "[typecheck, links] }\n            to: nowhere", `${write}/to`],
  ["an unknown role", "worker: implementer\n            prompt: Write", "worker: nobody\n            prompt: Write", `${write}/worker`],
  ["an unknown check", "[typecheck, links]", "[typecheck, links, lint]", `${write}/x-churn/checks/2`],
  ["another lane's check", "[typecheck, links]", "[typecheck, links, smoke]", `${write}/x-churn/checks/2`],
  ["a check that shadows", 'links: { run: "true" }', 'links: { run: "true" }\n        test: { run: "true", required: false }', `${docs}/checks/test`],
  ["a check named like a setup command", 'links: { run: "true" }', 'links: { run: "true" }\n        setup-1: { run: "true", required: false }', `${docs}/checks/setup-1`],
  ["a check named like a lane's check", 'links: { run: "true" }', 'links: { run: "true" }\n        "hotfix:smoke": { run: "true", required: false }', `${docs}/checks/hotfix:smoke`],
  ["a required addition no stage runs", "[typecheck, links]", "[typecheck]", `${docs}/checks/links`],
  ["a blank goal", "goal: Change the documents.", "goal: ' '", `${docs}/goal`],
  ["a bad id", "    docs:\n", "    Docs:\n", "/x-churn/lanes/Docs"],
  ["an unknown key", "      goal: Change the documents.\n", "      goal: Change the documents.\n      colour: red\n", `${docs}/colour`],
  ["x-churn where nothing reads it", "start: { to: write }", "start: { to: write, x-churn: {} }", `${docs}/blueprint/start/x-churn`],
  ["an unknown stage x-churn key", "[typecheck, links] }", "[typecheck, links], colour: red }", `${write}/x-churn/colour`],
  ["a stage that extends", "            prompt: Write the documents.\n", "            prompt: Write the documents.\n            extends: team/flow\n", `${write}/extends`],
  ["a nested scope", "            prompt: Write the documents.\n", "            prompt: Write the documents.\n            start: { to: a }\n", `${write}/start`],
];

for (const [name, from, to, path] of laneCases) {
  test(`fails in a lane: ${name}`, async () => {
    const result = await load(inLanes(from, to));
    assert.equal(result.ok, false);
    assert.ok(
      result.problems.some((p) => p.level === "error" && p.file === "factory.yaml" && p.path === path),
      `no error at ${path}: ${JSON.stringify(result.problems, null, 2)}`,
    );
  });
}

test("fails: empty lanes", async () => {
  const result = await load(replace(example, factory, "\nblueprint:\n", "  lanes: {}\n\nblueprint:\n"));
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => p.path === "/x-churn/lanes"), JSON.stringify(result.problems));
});

test("a lane's goal, stage and check are in the hash and the diff", async () => {
  const loaded = async (files: Files) => {
    const result = await load(files);
    assert.ok(result.ok, JSON.stringify(result.problems, null, 2));
    return result;
  };
  const before = await loaded(withLanes);
  for (const [from, to, path] of [
    ["goal: Change the documents.", "goal: Change the docs.", "lanes.docs.goal"],
    ["prompt: Write the documents.", "prompt: Write them.", "lanes.docs.stages.write.prompt"],
    ['links: { run: "true" }', 'links: { run: "false" }', "lanes.docs.checks.links.run"],
  ] as const) {
    const after = await loaded(inLanes(from, to));
    assert.notEqual(after.hash, before.hash);
    assert.deepEqual(diffDefinitions(before.definition, after.definition).map((c) => c.path), [path]);
  }
});

test("a factory without lanes has no lanes key, and the starter declares three", async () => {
  const assets = directorySource(fileURLToPath(new URL("../../../cli/assets", import.meta.url)));
  const starter = Object.fromEntries(
    await Promise.all(
      (await assets.list("starter-factory")).map(async (path) => [
        path.replace("starter-factory/", ".factory/"),
        (await assets.read(path))!.replace(/\{\{(id|account|owner|name|target)\}\}/g, (_, key) => (key === "target" ? "main" : "x")),
      ]),
    ),
  );
  const plain = await load(example);
  assert.ok(plain.ok, JSON.stringify(plain.problems, null, 2));
  assert.equal(Object.hasOwn(plain.definition, "lanes"), false);
  const shipped = await load(starter);
  assert.ok(shipped.ok, JSON.stringify(shipped.problems, null, 2));
  assert.deepEqual(Object.keys(shipped.definition.lanes ?? {}), ["build", "architecture", "line-assembly"]);
});

test("resolveLane names a declared lane, and lists them when it cannot", async () => {
  const plain = await definitionOf(example);
  assert.equal(resolveLane(plain), null);
  assert.throws(() => resolveLane(plain, "docs"), LaneError);

  const d = await definitionOf(withLanes);
  assert.equal(resolveLane(d, "docs"), "docs");
  for (const requested of [undefined, "gone", "constructor"]) {
    assert.throws(
      () => resolveLane(d, requested),
      (error: Error) =>
        error instanceof LaneError &&
        error.message.includes("docs: Change the documents.") &&
        error.message.includes("hotfix: Fix an urgent bug."),
    );
  }
});

test("laneDefinition gives a lane's blueprint and the roles that it uses", async () => {
  const d = await definitionOf(addDriver(addLead(addCurator(withLanes))));
  assert.equal(laneDefinition(d, null), d);

  const lane = laneDefinition(d, "docs");
  assert.equal(lane.start, "write");
  assert.equal(lane.stages, d.lanes!.docs!.stages);
  assert.equal(lane.checks, d.lanes!.docs!.checks);
  assert.deepEqual(Object.keys(lane.roles).sort(), ["curator", "driver", "foreman", "implementer", "lead"]);

  for (const gone of ["gone", "constructor"]) {
    assert.throws(
      () => laneDefinition(d, gone),
      (error: Error) => error instanceof LaneError && error.message.includes(`"${gone}"`) && error.message.includes("hotfix"),
    );
  }
  const plain = await definitionOf(example);
  assert.throws(() => laneDefinition(plain, "docs"), LaneError);
});

test("a limit must be a positive number, and no other limit exists", async () => {
  for (const limits of ["{ minutes: 0 }", "{ diffLines: -1 }", "{ minutes: '30' }", "{ tokens: 5 }"]) {
    const result = await load(replace(example, implementer, "x-churn:\n", `x-churn:\n  limits: ${limits}\n`));
    assert.equal(result.ok, false, limits);
  }
});
