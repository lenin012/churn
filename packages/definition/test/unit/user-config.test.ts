import assert from "node:assert/strict";
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { UserConfig } from "@churn/contracts";
import {
  approveHomeCommit, checkAccount, declareSide, factoryAccount, factoryId, factoryIdProblem, loadUserConfig, registerFactory,
  registerHome, relinkFactory,
} from "../../src/index.ts";
import { exampleRepo } from "../helpers.ts";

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

test("the console's models load, and an absent console stays absent", async (t) => {
  const dir = await temporary(t);
  const set = { defaultModel: "openai-codex/a", allowedModels: ["openai-codex/a", "openai-codex/b"] };
  await writeFile(join(dir, "config.yaml"), JSON.stringify({ console: set }));
  assert.deepEqual((await loadUserConfig(dir)).console, set);
  await writeFile(join(dir, "config.yaml"), "maxWorkers: 2\n");
  assert.ok(!("console" in (await loadUserConfig(dir))));
});

test("the price card's path is expanded, an absent one stays absent, and another key is refused", async (t) => {
  const dir = await temporary(t);
  const write = (text: string) => writeFile(join(dir, "config.yaml"), text);
  await write("reporting: { priceCardPath: ~/prices.json }\n");
  assert.deepEqual((await loadUserConfig(dir)).reporting, { priceCardPath: join(homedir(), "prices.json") });
  await write("maxWorkers: 2\n");
  assert.ok(!("reporting" in (await loadUserConfig(dir))));
  await write("reporting: { priceCardPath: /p.json, currency: eur }\n");
  await assert.rejects(loadUserConfig(dir), /\/reporting\/currency unknown key/);
});

test("bad console models are refused", async (t) => {
  const dir = await temporary(t);
  const cases: [console: string, diagnostic: RegExp][] = [
    ["{ allowedModels: [] }", /\/console\/allowedModels /],
    ["{ allowedModels: [a/b, a/b] }", /\/console\/allowedModels /],
    ["{ allowedModels: [gpt] }", /\/console\/allowedModels\/0 /],
    ["{ defaultModel: gpt }", /\/console\/defaultModel /],
    ["{ fallbackModel: a/b }", /\/console\/fallbackModel unknown key/],
  ];
  for (const [console_, diagnostic] of cases) {
    await writeFile(join(dir, "config.yaml"), `console: ${console_}\n`);
    await assert.rejects(loadUserConfig(dir), diagnostic, console_);
  }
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

test("driver settings and dropped variables load as written", async (t) => {
  const dir = await temporary(t);
  const driver = {
    model: "opus",
    codexModel: "gpt-example",
    settings: {
      statusLine: { type: "command", command: "status", padding: 0 },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "done" }] }], PostModelSwitch: [] },
      enabledPlugins: { "model-helper@market": true },
    },
    env: { CHURN_DRIVER_POLL_SECONDS: "5" },
  };
  const dropEnv = ["EXAMPLE_TOKEN", "GATEWAY_*"];
  await writeFile(join(dir, "config.yaml"), JSON.stringify({ accounts: { personal: { dropEnv } }, driver }));
  const config = await loadUserConfig(dir);
  assert.deepEqual(config.driver, driver);
  assert.deepEqual(config.accounts.personal, { env: {}, secretEnv: {}, dropEnv });
  await writeFile(join(dir, "config.yaml"), JSON.stringify({ driver: { model: driver.model } }));
  assert.deepEqual((await loadUserConfig(dir)).driver, { model: "opus" });
});

async function assertRefused(dir: string, text: string, diagnostic: RegExp): Promise<void> {
  await writeFile(join(dir, "config.yaml"), `${text}\n`);
  await assert.rejects(loadUserConfig(dir), (error: Error) => {
    assert.match(error.message, diagnostic, text);
    assert.doesNotMatch(error.message, /sesame/, text);
    return true;
  }, text);
}

test("an account's MCP servers load as written", async (t) => {
  const dir = await temporary(t);
  const mcpServers = {
    docs: { url: "https://example.test/mcp", headers: { Authorization: "token" }, tools: ["search", "read-page"] },
    local: { command: "server", args: ["--stdio"], env: { A: "b" }, tools: [] },
  };
  await writeFile(join(dir, "config.yaml"), JSON.stringify({ accounts: { personal: { mcpServers }, other: {} } }));
  const { accounts } = await loadUserConfig(dir);
  assert.deepEqual(accounts.personal, { env: {}, secretEnv: {}, mcpServers });
  assert.deepEqual(accounts.other, { env: {}, secretEnv: {} });
});

test("malformed MCP servers are refused without their values", async (t) => {
  const dir = await temporary(t);
  const at = "/accounts/a/mcpServers";
  const url = "https://sesame.test";
  const docs = (server: object, path: string): [object, RegExp] => [{ docs: server }, new RegExp(`${at}/docs${path}`)];
  const cases: [mcpServers: object, diagnostic: RegExp][] = [
    docs({ tools: ["sesame"] }, ""),
    docs({ command: "sesame", url, tools: [] }, " "),
    docs({ url, args: ["sesame"], tools: [] }, "/command"),
    docs({ url, env: { A: "sesame" }, tools: [] }, "/command"),
    docs({ command: "sesame", headers: { A: "sesame" }, tools: [] }, "/url"),
    docs({ url: "sesame", tools: [] }, "/url"),
    docs({ command: "sesame", env: { A: ["sesame"] }, tools: [] }, "/env/A"),
    docs({ url, headers: { A: ["sesame"] }, tools: [] }, "/headers/A"),
    docs({ url, tools: [], extra: "sesame" }, "/extra unknown key"),
    docs({ url }, "/tools"),
    docs({ url, tools: "sesame" }, "/tools"),
    docs({ url, tools: ["sesame", "sesame"] }, "/tools"),
    ...["*", "sesame*", "a(sesame)", "a__sesame", "_sesame", "sesame_", "a.sesame", "", 1].map((tool) =>
      docs({ url, tools: [tool] }, "/tools/0"),
    ),
    ...["*", "a__sesame", "a.sesame", "_sesame"].map((name): [object, RegExp] => [
      { [name]: { url, tools: [] } },
      new RegExp(`${at} `),
    ]),
  ];
  for (const [mcpServers, diagnostic] of cases) {
    await assertRefused(dir, JSON.stringify({ accounts: { a: { mcpServers } } }), diagnostic);
  }
});

async function skillFolder(dir: string, path: string): Promise<string> {
  const folder = join(dir, path);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), "# skill\n");
  return folder;
}

test("each project keeps its own driver resources", async (t) => {
  const dir = await temporary(t);
  const home = await temporary(t);
  const before = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = before;
  });
  const absolute = await skillFolder(await temporary(t), "absolute");
  const inHome = await skillFolder(home, "in-home");
  const relative = await skillFolder(dir, "skills/relative");
  const docs = { url: "https://example.test/mcp", headers: { Authorization: "token" }, tools: ["search"] };
  const local = { command: "server", args: ["--stdio"], env: { A: "b" }, tools: [] };
  await writeFile(join(dir, "config.yaml"), JSON.stringify({
    factories: [
      { path: "/one", driver: { mcpServers: { docs }, skills: [absolute, "~/in-home", "skills/relative"] } },
      { path: "/two", driver: { mcpServers: { local } } },
      { path: "/three" },
    ],
  }));
  assert.deepEqual((await loadUserConfig(dir)).factories, [
    { path: "/one", driver: { mcpServers: { docs }, skills: [absolute, inHome, relative] } },
    { path: "/two", driver: { mcpServers: { local } } },
    { path: "/three" },
  ]);
});

test("edits of a registration keep its driver resources", async (t) => {
  const dir = await temporary(t);
  const skill = await skillFolder(dir, "skills/mine");
  const [first, second] = ["a".repeat(40), "b".repeat(40)];
  await writeFile(
    join(dir, "config.yaml"),
    "factories:\n  - path: /code\n    driver: # mine\n      skills: [skills/mine]\n",
  );
  await declareSide(dir, "work");
  await registerHome(dir, "/code", { path: "/home", commit: first });
  await approveHomeCommit(dir, "/code", first, second);
  await relinkFactory(dir, "/code", { path: "/moved", home: "/moved-home" });
  assert.ok((await readFile(join(dir, "config.yaml"), "utf8")).includes("# mine"));
  assert.deepEqual((await loadUserConfig(dir)).factories, [
    { path: "/moved", home: { path: "/moved-home", commit: second }, driver: { skills: [skill] } },
  ]);
});

test("malformed driver resources are refused by project, entry and field, without their values", async (t) => {
  const dir = await temporary(t);
  const url = "https://sesame.test";
  const at = '/factories/1/driver';
  const docs = `${at}/mcpServers/docs`;
  const named = (field: string, message: string) => new RegExp(`: ${field} \\(project "/code"\\) ${message}`);
  const server = (value: object, field: string, message = ""): [object, RegExp] => [
    { mcpServers: { docs: value } },
    named(`${docs}${field}`, message),
  ];
  const cases: [driver: unknown, diagnostic: RegExp][] = [
    [{ mcpServers: { churn: { url, tools: [] } } }, named(`${at}/mcpServers/churn`, "is a reserved server name")],
    server({ url }, "/tools"),
    server({ command: "sesame", url, tools: [] }, ""),
    server({ tools: ["sesame"] }, "/command"),
    server({ url, args: ["sesame"], tools: [] }, "/command"),
    server({ command: "sesame", headers: { A: "sesame" }, tools: [] }, "/url"),
    server({ url: "sesame", tools: [] }, "/url"),
    server({ command: "sesame", args: [["sesame"]], tools: [] }, "/args/0"),
    server({ url, tools: ["sesame*"] }, "/tools/0"),
    server({ command: "sesame", env: { sesame: ["sesame"] }, tools: [] }, "/env"),
    server({ url, headers: { sesame: 1 }, tools: [] }, "/headers"),
    server({ url, tools: [], sesame: "sesame" }, "", "unknown key"),
    [{ mcpServers: { "a.sesame": { url, tools: [] } } }, named(`${at}/mcpServers`, "")],
    [{ mcpServers: { "a.sesame": { url, tools: "sesame" } } }, named(`${at}/mcpServers`, "")],
    [{ sesame: "sesame" }, named(at, "unknown key")],
    [{ skills: ["sesame", "sesame"] }, named(`${at}/skills`, "")],
    [{ skills: [""] }, named(`${at}/skills/0`, "")],
    ["sesame", named(at, "must be object")],
  ];
  for (const [driver, diagnostic] of cases) {
    await assertRefused(dir, JSON.stringify({ factories: [{ path: "/other" }, { path: "/code", driver }] }), diagnostic);
  }
});

test("a driver skill needs a readable SKILL.md and its own folder name", async (t) => {
  const dir = await temporary(t);
  const first = await skillFolder(dir, "a/Review");
  const second = await skillFolder(dir, "b/review");
  await mkdir(join(dir, "sesame-empty"));
  await mkdir(join(dir, "sesame-folder/SKILL.md"), { recursive: true });
  const unreadable = await skillFolder(dir, "sesame-unreadable");
  await chmod(join(unreadable, "SKILL.md"), 0);
  const load = (skills: string[]) => JSON.stringify({ factories: [{ path: "/code", driver: { skills } }] });
  const at = '/factories/0/driver/skills';
  const missing = ["sesame-missing", "sesame-empty", "sesame-folder"];
  // Root reads a file whatever its mode says.
  if (process.getuid?.() !== 0) missing.push("sesame-unreadable");
  for (const skill of missing) {
    await assertRefused(dir, load([skill]), new RegExp(`${at}/0 \\(project "/code"\\) has no readable SKILL\\.md$`));
  }
  await assertRefused(dir, load([first, second]), new RegExp(`${at}/1 \\(project "/code"\\) has the same folder name`));
});

test("YAML that does not parse is refused without its text", async (t) => {
  const dir = await temporary(t);
  const warnings: Error[] = [];
  const warned = (warning: Error) => warnings.push(warning);
  process.on("warning", warned);
  t.after(() => process.off("warning", warned));
  await assertRefused(dir, "secrets: {}\nfactories: [{ path: sesame", /config\.yaml: not valid YAML at line \d+, column \d+ \([A-Z_]+\)$/);
  await assertRefused(dir, "maxWorkers: *sesame", /config\.yaml: not valid YAML: an alias cannot be resolved$/);
  // The library would warn of a mapping used as a key, and quote it.
  await assertRefused(
    dir,
    "factories:\n  - path: /code\n    driver:\n      ? { sesame: 1 }\n      : 2",
    /\/factories\/0\/driver \(project "\/code"\) unknown key$/,
  );
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(warnings, []);
});

test("malformed driver settings and dropEnv entries are refused without their values", async (t) => {
  const dir = await temporary(t);
  const cases: [text: string, diagnostic: RegExp][] = [
    ['driver: { model: " " }', /\/driver\/model /],
    ['driver: { model: "-sesame" }', /\/driver\/model /],
    ['driver: { codexModel: "" }', /\/driver\/codexModel /],
    ['driver: { codexModel: "sesame value" }', /\/driver\/codexModel /],
    ['driver: { codexModel: "-sesame" }', /\/driver\/codexModel /],
    ["driver: { codexModel: [sesame] }", /\/driver\/codexModel /],
    ["driver: { extra: sesame }", /\/driver\/extra unknown key/],
    ["driver: { settings: sesame }", /\/driver\/settings must be object/],
    ["driver: { settings: { statusLine: sesame } }", /\/driver\/settings\/statusLine /],
    ["driver: { settings: { statusLine: { type: sesame, command: x } } }", /\/statusLine\/type /],
    ["driver: { settings: { statusLine: { command: sesame } } }", /\/statusLine\/type /],
    ['driver: { settings: { statusLine: { type: command, command: "" } } }', /\/statusLine\/command /],
    ["driver: { settings: { hooks: { Stop: sesame } } }", /\/driver\/settings\/hooks\/Stop /],
    ["driver: { env: { A: [sesame] } }", /\/driver\/env\/A must be string/],
    ['driver: { env: { "A=sesame": x } }', /\/driver\/env /],
    ['accounts: { a: { dropEnv: ["*"] } }', /\/accounts\/a\/dropEnv\/0 /],
    ['accounts: { a: { dropEnv: ["A*B"] } }', /\/accounts\/a\/dropEnv\/0 /],
    ['accounts: { a: { dropEnv: ["A=sesame"] } }', /\/accounts\/a\/dropEnv\/0 /],
  ];
  for (const [text, diagnostic] of cases) await assertRefused(dir, text, diagnostic);
});

test("dropEnv cannot drop a variable that a session needs", async (t) => {
  const dir = await temporary(t);
  for (const entry of ["HOME", "PATH", "HC_SESSION", "CHURN_STATE_DIR", "H*", "C*", "CHURN_X*", "HC_*"]) {
    await assertRefused(dir, `accounts: { a: { dropEnv: ["${entry}"] } }`, /\/accounts\/a\/dropEnv "/);
  }
});

test("driver.env cannot set the login, the route or the factory", async (t) => {
  const dir = await temporary(t);
  const names = [
    "ANTHROPIC_BASE_URL", "HC_SESSION", "PATH", "HOME", "CHURN_STATE_DIR", "CLAUDE_CONFIG_DIR",
    "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
    "CLAUDE_CODE_API_KEY_HELPER_TTL_MS", "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "CLAUDE_CODE_SIMPLE",
    "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT", "CLAUDE_CODE_SAFE_MODE", "CLAUDE_CODE_PROCESS_WRAPPER",
  ];
  for (const name of names) {
    await assertRefused(dir, `driver: { env: { ${name}: sesame } }`, new RegExp(`/driver/env ${name} `));
  }
});

test("driver.settings cannot set what Churn owns", async (t) => {
  const dir = await temporary(t);
  const top = [
    "model", "availableModels", "fastMode", "agent", "outputStyle", "systemPrompt", "claudeMd", "env", "apiKeyHelper",
    "awsAuthRefresh", "forceLoginMethod", "signInUrl", "idpSettings", "provider", "gatewayUrl", "processWrapper",
    "awsCredentialExport", "disableAllHooks", "disable_all_hooks", "allowManagedHooksOnly",
  ];
  for (const key of top) {
    await assertRefused(dir, `driver: { settings: { ${key}: sesame } }`, new RegExp(`/driver/settings/${key} `));
  }
  const nested = ["model", "env", "outputStyle", "systemPrompt", "appendSystemPrompt", "apiKeyHelper", "disable_all_hooks"];
  for (const key of nested) {
    await assertRefused(dir, `driver: { settings: { hooks: { Stop: [{ ${key}: sesame }] } } }`, new RegExp(`/hooks/Stop/0/${key} `));
  }
  await assertRefused(
    dir,
    "driver: { settings: { hooks: { Stop: &stop [{ env: sesame }] }, other: *stop } }",
    /\/driver\/settings\/hooks\/Stop\/0\/env /,
  );
  await assertRefused(dir, "secrets: { s: { command: [&name sesame] } }\ndriver: { settings: { other: { model: *name } } }", /\/other\/model /);
});
