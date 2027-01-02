// `churn --skill`: the selected release's driver skill, with the facts of the project that it is run in.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { codexWait, driverFacts } from "../../src/driver-codex.ts";
import { driverProject } from "../../src/driver-project.ts";
import { claudeWait, driverInput } from "../../src/driver.ts";
import { CHURN_CONFIG_DIR, churn, cli, HOME, makeRepo, repo, root } from "../env.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { pin } from "../release-env.ts";

makeRepo(foremanFactory());

const skill = readFileSync(new URL("../../../../skills/churn-driver/SKILL.md", import.meta.url), "utf8");
const outside = join(root, "outside");
mkdirSync(outside);

const config = (factories: string, extra = "") => writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"),
  `accounts:\n  personal: {}\n  work: {}\n${extra}factories:\n${factories}`);
const register = () => config(`  - path: ${repo}\n`);

function printed(cwd: string, env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [cli, "--skill"], { cwd, env: { ...process.env, ...env }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result;
}

test("usage ends with the pointer to the skill", () => {
  assert.equal(churn(["--help"]).stdout.trimEnd().split("\n").at(-1), "Agent? Run: churn --skill");
});

test("outside a project the output is the skill file, with no skill installed", () => {
  config("  []\n");
  assert.equal(existsSync(join(HOME!, ".claude/skills")), false);
  // In no repository, and in one that is not registered.
  for (const cwd of [outside, repo]) {
    const result = printed(cwd);
    assert.equal(result.stdout, skill);
    assert.equal(result.stderr, "");
  }
});

test("the selected release prints its own skill", async () => {
  const state = join(root, "released-state");
  const tree = await pin(state, "skill", "SKILL");
  appendFileSync(join(tree, "skills/churn-driver/SKILL.md"), "\nOf the release.\n");
  assert.equal(printed(outside, { CHURN_STATE_DIR: state }).stdout, `${skill}\nOf the release.\n`);
});

test("in a project the skill is followed by its facts and both wait commands", async () => {
  register();
  const input = await driverInput(await driverProject(repo));
  const result = printed(repo);
  assert.equal(result.stderr, "");
  const text = result.stdout;
  assert.ok(text.startsWith(`${skill}\n# This project\n\n${driverFacts(input)}\n`), text);
  assert.ok(text.includes(`Claude Code:\n\n\`\`\`sh\n${claudeWait(input)}\n\`\`\``), text);
  assert.ok(text.includes(`Codex:\n\n\`\`\`sh\n${codexWait(input)}\n\`\`\``), text);
  assert.ok(existsSync(input.helper), input.helper);
  assert.equal(existsSync(input.churn), false);
  assert.match(text, /The Churn shim does not exist yet/);
  for (const launchOnly of ["In your first turn", "First, call the project-bound", "Handle current work first"]) {
    assert.ok(!text.includes(launchOnly), launchOnly);
  }
});

test("printing the skill writes nothing", () => {
  register();
  const state = join(root, "listed-state");
  mkdirSync(state);
  writeFileSync(join(state, "kept"), "");
  const listing = () => readdirSync(state, { recursive: true }).sort();
  const before = listing();
  assert.match(printed(repo, { CHURN_STATE_DIR: state }).stdout, /^# This project$/m);
  assert.deepEqual(listing(), before);
});

test("a refused project gets the skill without its facts", () => {
  config(`  - path: ${repo}\n`, `trees:\n  - { path: ${root}, accounts: [work] }\n`);
  const result = printed(repo);
  assert.equal(result.stdout, skill);
  assert.match(result.stderr, /^The facts of this project are left out[^\n]*\n$/);
  assert.ok(!result.stderr.includes(root), result.stderr);
});

test("`--skill` works only alone and not for a worker", () => {
  register();
  for (const args of [["--skill", "extra"], ["--skill", "--json"], ["--repo", repo, "--skill"]]) {
    const result = churn(args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
  }
  const worker = churn(["--skill"], { CHURN_WORKER: "1" });
  assert.equal(worker.status, 1);
  assert.equal(worker.stdout, "");
  assert.match(worker.stderr, /a worker may run no churn command/);
});
