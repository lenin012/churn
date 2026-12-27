import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { UserConfig } from "@churn/contracts";
import {
  checkAccount,
  directorySource,
  factoryId,
  factoryIdProblem,
  loadDefinition,
  loadUserConfig,
  registerFactory,
} from "../src/index.ts";
import { exampleRepo } from "./helpers.ts";

async function temporary(t: test.TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "sf-config-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("a missing config gives the defaults", async (t) => {
  assert.deepEqual(await loadUserConfig(await temporary(t)), {
    maxWorkers: 3,
    factories: [],
    accounts: {},
    trees: [],
    secrets: {},
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  });
});

test("allowance thresholds are completed with the defaults", async (t) => {
  const dir = await temporary(t);
  const cases: [text: string, slowPercent: number, holdPercent: number][] = [
    ["maxWorkers: 2\n", 80, 95],
    ["allowance: {}\n", 80, 95],
    ["allowance: { claude: {} }\n", 80, 95],
    ["allowance: { claude: { slowPercent: 50 } }\n", 50, 95],
    ["allowance: { claude: { holdPercent: 90 } }\n", 80, 90],
    ["allowance: { claude: { slowPercent: 60.5, holdPercent: 70 } }\n", 60.5, 70],
    ["allowance: { claude: { slowPercent: 0, holdPercent: 100 } }\n", 0, 100],
  ];
  for (const [text, slowPercent, holdPercent] of cases) {
    await writeFile(join(dir, "config.yaml"), text);
    assert.deepEqual((await loadUserConfig(dir)).allowance, { claude: { slowPercent, holdPercent } }, text);
  }
});

test("bad allowance thresholds are refused", async (t) => {
  const dir = await temporary(t);
  const cases: [allowance: string, diagnostic: RegExp][] = [
    ["{ claude: { slowPercent: -1 } }", /\/allowance\/claude\/slowPercent /],
    ["{ claude: { holdPercent: 101 } }", /\/allowance\/claude\/holdPercent /],
    ['{ claude: { slowPercent: "80" } }', /\/allowance\/claude\/slowPercent /],
    ["{ claude: { slowPercent: 90, holdPercent: 90 } }", /\/allowance\/claude slowPercent 90 .* holdPercent 90/],
    ["{ claude: { slowPercent: 90, holdPercent: 70 } }", /\/allowance\/claude slowPercent 90 .* holdPercent 70/],
    ["{ claude: { slowPercent: 96 } }", /\/allowance\/claude slowPercent 96 .* holdPercent 95/],
    ["{ claude: { holdPercent: 80 } }", /\/allowance\/claude slowPercent 80 .* holdPercent 80/],
    ["{ codex: {} }", /\/allowance\/codex unknown key/],
    ["{ claude: { stopPercent: 99 } }", /\/allowance\/claude\/stopPercent unknown key/],
  ];
  for (const [allowance, diagnostic] of cases) {
    await writeFile(join(dir, "config.yaml"), `allowance: ${allowance}\n`);
    await assert.rejects(loadUserConfig(dir), diagnostic, allowance);
  }
});

test("paths are expanded and accounts completed", async (t) => {
  const dir = await temporary(t);
  await writeFile(join(dir, "config.yaml"), "factories: [{ path: ~/a }]\naccounts: { personal: {} }\ntrees: [{ path: ~/b, accounts: [personal] }]\n");
  const config = await loadUserConfig(dir);
  assert.deepEqual(config.factories, [{ path: join(homedir(), "a") }]);
  assert.deepEqual(config.trees, [{ path: join(homedir(), "b"), accounts: ["personal"] }]);
  assert.deepEqual(config.accounts, { personal: { env: {}, secretEnv: {} } });
});

test("an unknown key is refused", async (t) => {
  const dir = await temporary(t);
  await writeFile(join(dir, "config.yaml"), "factories: [{ path: /a, trustWorktrees: true }]\n");
  await assert.rejects(loadUserConfig(dir), /\/factories\/0\/trustWorktrees unknown key/);
  for (const key of ["port", "foremanModel"]) {
    await writeFile(join(dir, "config.yaml"), `${key}: 1\n`);
    await assert.rejects(loadUserConfig(dir), new RegExp(`/${key} unknown key`));
  }
});

test("registering keeps comments, and twice adds once", async (t) => {
  const root = await temporary(t);
  const repo = join(root, "repo");
  await cp(exampleRepo, repo, { recursive: true });
  for (const before of ["", "# mine\nmaxWorkers: 2 # the cap\n", "factories: [] # none yet\n"]) {
    const dir = join(await temporary(t), "config");
    await mkdir(dir);
    if (before !== "") await writeFile(join(dir, "config.yaml"), before);
    await registerFactory(dir, repo);
    await registerFactory(dir, repo);
    const text = await readFile(join(dir, "config.yaml"), "utf8");
    for (const comment of before.match(/# [a-z ]+/g) ?? []) assert.ok(text.includes(comment), text);
    assert.deepEqual((await loadUserConfig(dir)).factories, [{ path: repo }]);
  }
});

test("factoryId reads a checkout's id, and gives nothing without a factory", async (t) => {
  assert.equal(await factoryId(exampleRepo), "sf");
  assert.equal(await factoryId(await temporary(t)), undefined);
});

test("factoryId prefers x-churn, without falling back or writing", async (t) => {
  const root = await temporary(t);
  const source = await readFile(join(exampleRepo, ".factory/factory.yaml"), "utf8");
  const block = /^x-sf:\n(?: .*\n)+/m.exec(source)![0];
  const as = (key: string, id: string) => block.replace("x-sf:", `${key}:`).replace("id: sf", `id: ${id}`);
  const checkouts = {
    old: as("x-sf", "old"),
    new: as("x-churn", "new"),
    mixed: as("x-churn", "new") + as("x-sf", "old"),
    empty: "x-churn: {}\n" + as("x-sf", "old"),
  };
  const written: Record<string, string> = {};
  for (const [name, blocks] of Object.entries(checkouts)) {
    await cp(exampleRepo, join(root, name), { recursive: true });
    written[name] = source.replace(block, () => blocks);
    await writeFile(join(root, name, ".factory/factory.yaml"), written[name]!);
  }
  const at = (name: keyof typeof checkouts) => join(root, name);

  assert.deepEqual(
    await Promise.all([at("old"), at("new"), at("mixed"), at("empty")].map(factoryId)),
    ["old", "new", "new", undefined],
  );
  for (const [name, id] of [["old", "old"], ["new", "new"], ["mixed", "new"]] as const) {
    const result = await loadDefinition(directorySource(at(name)));
    assert.ok(result.ok, JSON.stringify(result.problems));
    assert.equal(result.definition.id, id);
  }

  const dir = join(root, "config");
  await registerFactory(dir, at("mixed"));
  const config = await loadUserConfig(dir);
  assert.equal((await factoryIdProblem(config, at("old"), "new"))?.path, "/x-sf/id");
  assert.equal(await factoryIdProblem(config, at("old"), "old"), undefined);
  await registerFactory(dir, at("old"));
  await assert.rejects(registerFactory(dir, at("new")), /already used/);
  await assert.rejects(registerFactory(dir, at("empty")), /factory\.yaml with x-sf\.id/);

  for (const [name, text] of Object.entries(written)) {
    assert.equal(await readFile(join(root, name, ".factory/factory.yaml"), "utf8"), text, name);
  }
});

test("a second factory with the same id is refused", async (t) => {
  const root = await temporary(t);
  const [first, second] = [join(root, "first"), join(root, "second")];
  await cp(exampleRepo, first, { recursive: true });
  await cp(exampleRepo, second, { recursive: true });
  await registerFactory(root, first);
  const problem = await factoryIdProblem(await loadUserConfig(root), second, "sf");
  assert.deepEqual([problem?.file, problem?.path], ["factory.yaml", "/x-sf/id"]);
  await assert.rejects(registerFactory(root, second), /already used/);
  await assert.rejects(registerFactory(root, join(root, "empty")), /factory\.yaml/);
});

test("checkAccount applies the longest matching tree", async (t) => {
  const root = await temporary(t);
  const at = (path: string) => join(root, path);
  for (const path of ["work/repo", "work/mine/repo", "personal/repo", "workshop", "free"]) {
    await mkdir(at(path), { recursive: true });
  }
  await symlink(at("work/repo"), at("free/link"));
  await symlink(at("personal"), at("alias"));
  const config: UserConfig = {
    maxWorkers: 3,
    factories: [],
    accounts: { work: { env: {}, secretEnv: {} }, personal: { env: {}, secretEnv: {} } },
    trees: [
      { path: at("work"), accounts: ["work"] },
      { path: at("work/mine"), accounts: ["personal"] },
      { path: at("alias"), accounts: ["personal"] },
    ],
    secrets: {},
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };
  const allowed = (account: string, path: string) => checkAccount(config, account, at(path)) === undefined;
  const expected: [path: string, work: boolean, personal: boolean][] = [
    ["work", true, false],
    ["work/repo", true, false],
    ["work/repo/not-yet", true, false],
    ["personal/repo", false, true],
    ["work/mine/repo", false, true],
    ["free", true, true],
    ["free/link", true, false],
    ["workshop", true, true],
  ];
  for (const [path, work, personal] of expected) {
    assert.deepEqual([allowed("work", path), allowed("personal", path)], [work, personal], path);
  }
  const unknown = checkAccount(config, "other", at("free"));
  assert.deepEqual([unknown?.level, unknown?.file, unknown?.path], ["error", "factory.yaml", "/x-sf/account"]);
});
