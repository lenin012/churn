import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { UserConfig } from "@churn/contracts";
import {
  checkAccount, declareSide, factoryAccount, factoryId, factoryIdProblem, loadUserConfig, registerFactory,
} from "../src/index.ts";
import { exampleRepo } from "./helpers.ts";

async function temporary(t: test.TestContext): Promise<string> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "churn-config-")));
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

test("a side loads, and another word is refused", async (t) => {
  const dir = await temporary(t);
  for (const side of ["work", "personal"]) {
    await writeFile(join(dir, "config.yaml"), `side: ${side}\n`);
    assert.equal((await loadUserConfig(dir)).side, side);
  }
  await writeFile(join(dir, "config.yaml"), "side: home\n");
  await assert.rejects(loadUserConfig(dir), /\/side /);
});

test("an account's pi sign-in directory is expanded", async (t) => {
  const dir = await temporary(t);
  await writeFile(join(dir, "config.yaml"), "accounts: { personal: { piSignInDir: ~/pi } }\n");
  assert.deepEqual((await loadUserConfig(dir)).accounts, {
    personal: { env: {}, secretEnv: {}, piSignInDir: join(homedir(), "pi") },
  });
  await writeFile(join(dir, "config.yaml"), 'accounts: { personal: { piSignInDir: "" } }\n');
  await assert.rejects(loadUserConfig(dir), /\/accounts\/personal\/piSignInDir /);
});

test("an account's pi models load, and need a default with a provider", async (t) => {
  const dir = await temporary(t);
  const load = async (piModels: string) => {
    await writeFile(join(dir, "config.yaml"), `accounts: { work: { piModels: ${piModels} } }\n`);
    return loadUserConfig(dir);
  };
  const models = { default: "anthropic/example-model", lead: "anthropic/example-small" };
  assert.deepEqual((await load(JSON.stringify(models))).accounts.work, { env: {}, secretEnv: {}, piModels: models });
  for (const piModels of [
    "{ lead: anthropic/example-model }",
    "{ default: anthropic/example-model, other: anthropic/example-model }",
    "{ default: example-model }",
    "{ default: anthropic/example-model, curator: example-model }",
    '{ default: "anthropic/example model" }',
  ]) {
    await assert.rejects(load(piModels), /\/accounts\/work\/piModels/, piModels);
  }
});

test("with a side, a directory outside every tree is refused", async (t) => {
  const root = await temporary(t);
  const at = (path: string) => join(root, path);
  for (const path of ["work/repo", "work/mine/repo", "free/repo"]) await mkdir(at(path), { recursive: true });
  await symlink(at("free/repo"), at("work/link"));
  const config: UserConfig = {
    maxWorkers: 3,
    factories: [],
    accounts: { work: { env: {}, secretEnv: {} }, personal: { env: {}, secretEnv: {} } },
    trees: [
      { path: at("work"), accounts: ["work"] },
      { path: at("work/mine"), accounts: ["personal"] },
    ],
    secrets: {},
    allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
  };
  assert.equal(checkAccount(config, "work", at("free/repo")), undefined);

  const sided: UserConfig = { ...config, side: "work" };
  assert.equal(checkAccount(sided, "work", at("work/repo")), undefined);
  assert.equal(checkAccount(sided, "personal", at("work/mine/repo")), undefined);
  assert.equal(checkAccount(sided, "work", at("work/mine/repo"))?.kind, "account_excluded");
  for (const path of ["free/repo", "work/link"]) {
    const problem = checkAccount(sided, "work", at(path));
    assert.equal(problem?.kind, "outside_trees", path);
    assert.ok(problem.remedy.includes(`for ${at("free")} that`), problem.remedy);
    assert.equal(problem.message, `${problem.reason}. ${problem.remedy}`);
    assert.ok(!problem.message.includes("\n"), problem.message);
  }
  assert.equal(checkAccount(sided, "other", at("work/repo"))?.kind, "unknown_account");
});

test("factoryAccount reads a checkout's account, and gives nothing without one", async (t) => {
  assert.equal(await factoryAccount(exampleRepo), "personal");
  const repo = await temporary(t);
  assert.equal(await factoryAccount(repo), undefined);
  await mkdir(join(repo, ".factory"));
  await writeFile(join(repo, ".factory/factory.yaml"), "x-churn: { account: 1 }\n");
  assert.equal(await factoryAccount(repo), undefined);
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

test("a project home loads with its path expanded, and comments survive a save", async (t) => {
  const dir = await temporary(t);
  for (const commit of ["a".repeat(40), "0".repeat(64)]) {
    await writeFile(
      join(dir, "config.yaml"),
      `# mine\nfactories:\n  - path: /code\n    home: { path: ~/home, commit: "${commit}" } # approved\n`,
    );
    const expected = [{ path: "/code", home: { path: join(homedir(), "home"), commit } }];
    assert.deepEqual((await loadUserConfig(dir)).factories, expected);
  }
  await declareSide(dir, "work");
  const text = await readFile(join(dir, "config.yaml"), "utf8");
  for (const comment of ["# mine", "# approved"]) assert.ok(text.includes(comment), text);
  assert.equal((await loadUserConfig(dir)).factories[0]!.home?.commit, "0".repeat(64));
});

test("a badly shaped project home is refused", async (t) => {
  const dir = await temporary(t);
  const sha = "a".repeat(40);
  const cases: [home: string, diagnostic: RegExp][] = [
    ["/home", /\/factories\/0\/home /],
    [`{ path: /home }`, /\/factories\/0\/home/],
    [`{ commit: "${sha}" }`, /\/factories\/0\/home/],
    [`{ path: "", commit: "${sha}" }`, /\/factories\/0\/home\/path /],
    [`{ path: /home, commit: main }`, /\/factories\/0\/home\/commit /],
    [`{ path: /home, commit: "${"a".repeat(39)}" }`, /\/factories\/0\/home\/commit /],
    [`{ path: /home, commit: "${"A".repeat(40)}" }`, /\/factories\/0\/home\/commit /],
    [`{ path: /home, commit: "${sha}", branch: main }`, /\/factories\/0\/home\/branch unknown key/],
  ];
  for (const [home, diagnostic] of cases) {
    await writeFile(join(dir, "config.yaml"), `factories: [{ path: /code, home: ${home} }]\n`);
    await assert.rejects(loadUserConfig(dir), diagnostic, home);
  }
});

test("declaring a side keeps the rest, once, and refuses another side", async (t) => {
  for (const before of ["", "# mine\nmaxWorkers: 2 # the cap\n"]) {
    const dir = join(await temporary(t), "config");
    await mkdir(dir);
    if (before !== "") await writeFile(join(dir, "config.yaml"), before);
    await declareSide(dir, "work");
    const text = await readFile(join(dir, "config.yaml"), "utf8");
    for (const comment of before.match(/# [a-z ]+/g) ?? []) assert.ok(text.includes(comment), text);
    assert.equal((await loadUserConfig(dir)).side, "work");
    await declareSide(dir, "work");
    await assert.rejects(declareSide(dir, "personal"), /the side is work, not personal/);
    assert.equal(await readFile(join(dir, "config.yaml"), "utf8"), text);
  }
});

test("factoryId reads a checkout's id, and gives nothing without a factory", async (t) => {
  assert.equal(await factoryId(exampleRepo), "churn");
  assert.equal(await factoryId(await temporary(t)), undefined);
});

test("a second factory with the same id is refused", async (t) => {
  const root = await temporary(t);
  const [first, second] = [join(root, "first"), join(root, "second")];
  await cp(exampleRepo, first, { recursive: true });
  await cp(exampleRepo, second, { recursive: true });
  await registerFactory(root, first);
  const problem = await factoryIdProblem(await loadUserConfig(root), second, "churn");
  assert.deepEqual([problem?.file, problem?.path], ["factory.yaml", "/x-churn/id"]);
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
  assert.deepEqual([unknown?.level, unknown?.file, unknown?.path], ["error", "factory.yaml", "/x-churn/account"]);
});
