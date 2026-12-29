// A candidate release is made from one commit of the source, and proven by all of that commit's checks.
import { git, root, TEST_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { migrations } from "../../src/db.ts";
import { prepareRelease, resolveCommit, sourceOf } from "../../src/release-prepare.ts";
import { mainOf, releasesDir, runtimeDir, schemaOf, type Selection } from "../../src/release-state.ts";
import { DEFINITION_COMMAND } from "../../src/validate-definition.ts";
import { foremanFactory } from "../foreman-factory.ts";
import { commit, extend, select, sourceRepo } from "../release-env.ts";

const FULL = `fixed: { run: "echo full-ran", runFiles: { run: "echo files-ran", files: "**/*.ts" } }`;
const DEFINITION = `\n    definition: { run: "${DEFINITION_COMMAND}", required: false }`;
const LANE = `
  lanes:
    docs:
      goal: Docs.
      checks: { extra: { run: "echo lane-ran" } }
      blueprint:
        worker: foreman
        start: { to: plan }
        stages:
          plan: { worker: planner, prompt: Plan., to: work }
          work: { worker: implementer, prompt: Work., x-churn: { checks: [extra] }, to: end }`;

function factory(check: string, more = "") {
  const files = foremanFactory();
  const yaml = files[".factory/factory.yaml"]!;
  const changed = yaml.replace(/ {4}fixed: .*\n/, () => `    ${check}${more}\n`);
  assert.notEqual(changed, yaml);
  return { ...files, ".factory/factory.yaml": changed };
}

// The loader warns of the guidance file that no role lists, which shows that the definition check read this source.
const source = sourceRepo(join(root, "source"), { ...factory(FULL, DEFINITION + LANE), "AGENTS.md": "x\n" });
const good = git(source, "rev-parse", "HEAD");
const top = join(root, "installation");
const log = (id: string, name: string) => readFileSync(join(releasesDir(top), id, "logs", name), "utf8");

const info = (runtime: string) => {
  const result = spawnSync(process.execPath, [mainOf(runtime), "release-info"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test("the default tip and an explicit revision resolve", async () => {
  const older = good;
  const tip = commit(source);
  assert.equal(await resolveCommit(source), tip);
  assert.equal(await resolveCommit(source, older.slice(0, 10)), older);
  assert.equal(await resolveCommit(source, "HEAD~1"), older);
  await assert.rejects(resolveCommit(source, "nothing"), /has no commit nothing/);
});

test("the first update runs in its own main checkout, and a later one keeps its source", async () => {
  // As the source's own code sees itself.
  symlinkSync(fileURLToPath(new URL("../../../../node_modules", import.meta.url)), join(source, "node_modules"));
  const own = await import(join(source, "packages/cli/src/release-prepare.ts")) as { sourceOf: typeof sourceOf };
  const cwd = process.cwd();
  try {
    process.chdir(join(source, "packages"));
    assert.equal(own.sourceOf(), source);
    process.chdir(root);
    assert.throws(() => own.sourceOf(), new RegExp(`run it in ${source}`));
  } finally {
    process.chdir(cwd);
  }

  const remembered = (path: string) => sourceOf({ source: path } as Selection);
  assert.equal(remembered(source), source);
  for (const path of [join(source, "packages"), join(root, "gone")]) {
    assert.throws(() => remembered(path), (error: Error) => error.message.includes(path));
  }
  await assert.rejects(prepareRelease(top, join(root, "gone"), good));
});

test("all checks run in full on a copy of its own, which outlives the source", { timeout: TEST_LIMIT_MS }, async () => {
  const chosen = await resolveCommit(source, good);
  const state = () => [git(source, "for-each-ref"), readFileSync(join(source, ".git/config"), "utf8"),
    git(source, "status", "--porcelain")];
  const before = state();
  const release = await prepareRelease(top, source, chosen);
  assert.deepEqual(state(), before);
  assert.deepEqual([release.commit, release.schema], [good, schemaOf(migrations)]);
  assert.match(log(release.id, "fixed.log"), /full-ran/);
  assert.doesNotMatch(log(release.id, "fixed.log"), /files-ran/);
  assert.match(log(release.id, "docs:extra.log"), /lane-ran/);
  assert.equal(log(release.id, "definition.log"),
    "warning: .factory/../AGENTS.md: no role lists this file as guidance\nThe factory definition is valid.\n");

  const runtime = runtimeDir(top, release.id);
  assert.equal(git(runtime, "rev-parse", "HEAD"), good);
  assert.equal(git(runtime, "remote"), "");
  assert.ok(!existsSync(join(runtime, ".git/objects/info/alternates")));

  const away = join(root, "away");
  renameSync(source, away);
  try {
    assert.deepEqual(info(runtime), { protocol: 1, schema: release.schema });
    git(runtime, "fsck");
  } finally {
    renameSync(away, source);
  }
});

test("a branch that moves during the checks does not change the commit", { timeout: TEST_LIMIT_MS }, async () => {
  const moving = commit(source, factory(`fixed: { run: "git -C '${source}' commit -q --allow-empty -m moved" }`));
  const release = await prepareRelease(top, source, await resolveCommit(source));
  assert.equal(release.commit, moving);
  assert.equal(git(runtimeDir(top, release.id), "rev-parse", "HEAD"), moving);
  assert.notEqual(git(source, "rev-parse", "main"), moving);
});

test("`npm ci` keeps the environment, and a declared check sees only what it names", { timeout: TEST_LIMIT_MS }, async () => {
  const installed = join(root, "install-saw");
  const modules = fileURLToPath(new URL("../../../../node_modules", import.meta.url));
  const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  const postinstall = `echo \${OTHER-unset} > '${installed}' && rm -rf node_modules && ln -s '${modules}' node_modules`;
  const run = "echo named=\${NAMED-unset} other=\${OTHER-unset} state=$CHURN_STATE_DIR";
  const candidate = commit(source, {
    ...factory(`fixed: ${JSON.stringify({ run, inheritEnv: ["NAMED"] })}`),
    "package.json": JSON.stringify({ ...manifest, scripts: { postinstall } }),
  });
  Object.assign(process.env, { NAMED: "yes", OTHER: "yes" });
  try {
    const release = await prepareRelease(top, source, candidate);
    assert.equal(readFileSync(installed, "utf8"), "yes\n");
    const [, state] = /^named=yes other=unset state=(.*)$/m.exec(log(release.id, "fixed.log")) ?? [];
    assert.match(state ?? "", /churn-release-.*\/state$/);
    assert.notEqual(state, process.env.CHURN_STATE_DIR);
  } finally {
    delete process.env.NAMED;
    delete process.env.OTHER;
    // The later candidates take the manifest of the fixture.
    commit(source, { "package.json": JSON.stringify(manifest) });
  }
});

test("a candidate that only its own loader reads is proven by its checks", { timeout: TEST_LIMIT_MS }, async () => {
  const newer = sourceRepo(join(root, "newer"), factory(FULL, DEFINITION), { ownLoader: true });
  const release = await prepareRelease(top, newer, extend(newer));
  assert.match(log(release.id, "fixed.log"), /full-ran/);
  assert.match(log(release.id, "definition.log"), new RegExp(
    `^the loader of commit ${release.commit.slice(0, 7)} itself read the definition \\(ADR 0106\\): .*newKey: unknown key`));
  assert.match(log(release.id, "definition-info.install.log"), /"protocol":1/);

  const yaml = readFileSync(join(newer, ".factory/factory.yaml"), "utf8");
  const invalid = commit(newer, { ".factory/factory.yaml": yaml.replace("x-churn:\n", "x-churn:\n  otherKey: true\n") });
  const message = `invalid factory definition at ${invalid}: .factory/factory.yaml/x-churn/otherKey: unknown key`;
  await assert.rejects(prepareRelease(top, newer, invalid), (error: Error) => error.message === message);

  // Without the command, the running release's own reason is all that there is to tell.
  const main = readFileSync(join(newer, "packages/cli/src/main.ts"), "utf8");
  const without = commit(newer, { "packages/cli/src/main.ts": main.replaceAll('"definition-info"', '"gone"') });
  await assert.rejects(prepareRelease(top, newer, without), /`definition-info` of commit .* log .*otherKey: unknown key/s);
});

test("a candidate that fails is removed, its logs stay, and the selection is as it was", { timeout: TEST_LIMIT_MS }, async () => {
  await select(top, "r0");
  const selection = () => readFileSync(join(releasesDir(top), "current.json"), "utf8");
  const before = selection();

  const refused = async (files: Record<string, string>, diagnostic: RegExp) => {
    const candidate = commit(source, files);
    await assert.rejects(prepareRelease(top, source, candidate), diagnostic);
    const id = readdirSync(releasesDir(top)).find((name) => name.startsWith(candidate))!;
    assert.ok(!existsSync(runtimeDir(top, id)));
    assert.ok(existsSync(join(releasesDir(top), id, "logs")));
    assert.equal(selection(), before);
    return id;
  };
  const failed = await refused(factory(`fixed: { run: "false" }`), /check fixed failed, log .*fixed\.log/);
  assert.match(log(failed, "fixed.log"), /^churn: a check gets only a short environment\./);
  assert.doesNotMatch(log(failed, "npm-ci.install.log"), /inheritEnv/);
  await refused(factory(`fixed: { run: "sleep 30", timeoutMinutes: 0.005 }`), /check fixed timed out/);
  await refused(factory(`fixed: { run: "echo x > left-over" }`), /the checks changed the copy/);
  await refused({ ...factory(FULL), "packages/cli/src/main.ts": "process.exit(1);\n" }, /release-info/);
});
