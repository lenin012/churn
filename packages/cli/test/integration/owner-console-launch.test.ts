// `churn console` in an hc terminal. A stand-in takes the place of pi, and records what it was started with.
import {
  CHURN_CONFIG_DIR, CHURN_STATE_DIR, cli, finished, git, hc, HOME, makeRepo, repo, root, TEST_LIMIT_MS, until,
} from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Role, UserConfig } from "@churn/contracts";
import { attach, type Context, type Model, type Pi, type Provider } from "../../assets/owner-console/attach.ts";
import { type Binding, extensionFiles, fingerprint, TOOLS } from "../../assets/owner-console/binding.ts";
import { GUIDANCE } from "../../assets/owner-console/briefing.ts";
import { withoutPi } from "../fake.ts";
import type { ForemanContext } from "../../src/foreman.ts";
import { assertGuardBuilt, assertOwnSessions, consoleFolder, consoleRoute } from "../../src/owner-console-launch.ts";
import { piArgs } from "../../src/pi.ts";
import { foremanFactory, foremanWorker } from "../foreman-factory.ts";

const codex = "openai-codex/gpt-test";
const astra = "openai-codex/gpt-6.3-astra";
const sol = "openai-codex/gpt-6.2-sol";
const factory = (account = "personal") => {
  const files = foremanFactory();
  return {
    ...files,
    ".factory/factory.yaml": files[".factory/factory.yaml"]!.replace("account: personal", `account: ${account}`),
    ".factory/workers/foreman/worker.md": foremanWorker.replace("fake/fake", codex),
  };
};
makeRepo(factory());

function project(path: string, account = "personal") {
  for (const [name, text] of Object.entries(factory(account))) {
    mkdirSync(join(path, name, ".."), { recursive: true });
    writeFileSync(join(path, name), text);
  }
  git(path, "init", "-q", "-b", "main");
  git(path, "add", ".");
  git(path, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "f");
  return path;
}

const same = project(join(root, "other", "repo"));
const gatewayed = project(join(root, "gatewayed"), "work");
const nested = join(repo, "src", "deep");
mkdirSync(nested, { recursive: true });
const link = join(root, "link");
symlinkSync(repo, link);

const signIn = join(root, "sign-in");
const GATEWAY = "https://gateway.example.invalid/anthropic";
const workDir = join(root, "work-pi");
mkdirSync(signIn);
mkdirSync(workDir);
const AUTH = '{"synthetic":true}';
const MODELS = JSON.stringify({ providers: { anthropic: { baseUrl: GATEWAY } } });
writeFileSync(join(signIn, "auth.json"), AUTH);
writeFileSync(join(workDir, "auth.json"), AUTH);
writeFileSync(join(workDir, "models.json"), MODELS);
writeFileSync(join(workDir, "settings.json"), "{}");

function configure(
  side: "personal" | "work" | undefined,
  factories = [repo, same, gatewayed].map((path) => ({ path })),
  gateway = GATEWAY,
) {
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), JSON.stringify({
    ...(side && { side }),
    factories,
    trees: [{ path: root, accounts: ["personal", "work"] }],
    accounts: {
      personal: { piSignInDir: signIn },
      work: {
        piSignInDir: workDir,
        piModels: { default: "anthropic/claude-test" },
        env: { ANTHROPIC_BASE_URL: gateway },
        secretEnv: { ANTHROPIC_AUTH_TOKEN: "tok" },
      },
    },
    secrets: { tok: { command: ["/bin/echo", "sesame"] } },
  }));
}

const seenFile = join(root, "seen.json");
const standIn = join(root, "pi");
writeFileSync(standIn, `#!${process.execPath}
require("fs").writeFileSync(${JSON.stringify(seenFile)},
  JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env: process.env }));
`);
chmodSync(standIn, 0o755);

const environment = {
  HOME: HOME!,
  PATH: process.env.PATH!,
  CHURN_STATE_DIR: CHURN_STATE_DIR!,
  CHURN_CONFIG_DIR: CHURN_CONFIG_DIR!,
  HC_SESSION: process.env.HC_SESSION!,
  CHURN_PI: standIn,
  TERM: "xterm-256color",
  LC_ALL: "C",
  ANTHROPIC_API_KEY: "stray",
  ANTHROPIC_AUTH_TOKEN: "stray",
  OPENAI_API_KEY: "stray",
  GH_TOKEN: "stray",
};

let launches = 0;

/** Runs `churn console` to the end in a terminal, and returns what the stand-in saw. */
async function open(cwd: string, ...args: string[]) {
  rmSync(seenFile, { force: true });
  const { address } = await hc.run({
    name: `console${++launches}`,
    cwd,
    labels: {},
    command: { argv: [process.execPath, cli, "console", ...args] },
    env: environment,
  });
  const terminal = await finished(address);
  assert.equal(terminal.exit_code, 0, await hc.read(address, 50));
  const seen = JSON.parse(readFileSync(seenFile, "utf8")) as { args: string[]; cwd: string; env: Record<string, string> };
  const value = (flag: string): string => seen.args[seen.args.indexOf(flag) + 1]!;
  return {
    ...seen,
    binding: JSON.parse(seen.env.CHURN_CONSOLE!) as Binding,
    agent: value("--agent-dir"),
    sessions: value("--session-dir"),
    extension: value("-e"),
    value,
  };
}

const console_ = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [cli, "console", ...args], { cwd, env: { ...process.env }, encoding: "utf8" });

function refused(cwd: string, diagnostic: RegExp, ...args: string[]) {
  const result = console_(cwd, ...args);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, diagnostic);
  assert.doesNotMatch(result.stderr, /sesame/);
}

test("a console runs in the main checkout, with the account's sign-in and nothing else", { timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  const seen = await open(repo);
  const folder = consoleFolder(CHURN_STATE_DIR!, repo);
  assert.equal(seen.cwd, repo);
  assert.deepEqual(seen.args, [
    "--no-extensions", "-e", seen.extension,
    "--no-builtin-tools", "--tools", "read,grep,find,ls,churn_evidence,propose_edit,delegate",
    "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-approve", "--offline",
    "--append-system-prompt", GUIDANCE,
    "--agent-dir", seen.agent, "--session-dir", join(folder, "sessions"),
    "--model", astra, "--models", `${astra},${sol}`,
  ]);
  assert.ok(seen.extension.startsWith(join(folder, "snapshot")));
  assert.ok(seen.agent.startsWith(folder));
  assert.equal(readlinkSync(join(seen.agent, "auth.json")), join(signIn, "auth.json"));
  assert.equal(JSON.parse(readFileSync(join(seen.agent, "settings.json"), "utf8")).cacheWarming, "off");
  // The fixture's foreman runs another model, which the console does not follow.
  assert.deepEqual(seen.binding.route, { kind: "personal", model: astra, models: [astra, sol] });
  assert.deepEqual([seen.binding.repo, seen.binding.side, seen.binding.factory], [repo, "personal", "t"]);
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "GH_TOKEN", "CHURN_PI"]) {
    assert.equal(seen.env[name], undefined, name);
  }
  assert.deepEqual([seen.env.TERM, seen.env.LC_ALL], ["xterm-256color", "C"]);
  assert.equal(readFileSync(join(signIn, "auth.json"), "utf8"), AUTH);
  writeFileSync(join(seen.agent, "models.json"), "{}");
  assert.notEqual(fingerprint(seen.binding, seen.env.PATH), seen.binding.fingerprint);
  rmSync(join(seen.agent, "models.json"));
});

test("nested folders and symlinks share a console, and two checkouts of one name do not", { timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  const [plain, deep, linked, second] = [await open(repo), await open(nested), await open(link), await open(same)];
  assert.equal(deep.sessions, plain.sessions);
  assert.equal(linked.sessions, plain.sessions);
  assert.notEqual(second.sessions, plain.sessions);
  assert.notEqual(second.agent, plain.agent);
  assert.equal(readlinkSync(join(second.agent, "auth.json")), readlinkSync(join(plain.agent, "auth.json")));
});

test("a work console has the gateway's token and models, and no sign-in", { timeout: TEST_LIMIT_MS }, async () => {
  configure("work");
  const seen = await open(gatewayed);
  assert.equal(seen.env.ANTHROPIC_AUTH_TOKEN, "sesame");
  assert.equal(seen.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(seen.value("--model"), "anthropic/claude-test");
  assert.deepEqual(seen.binding.route, {
    kind: "work", model: "anthropic/claude-test", models: ["anthropic/claude-test"], baseUrl: GATEWAY,
  });
  assert.ok(!seen.env.CHURN_CONSOLE!.includes("sesame"));
  assert.ok(!existsSync(join(seen.agent, "auth.json")));
  assert.equal(readFileSync(join(seen.agent, "models.json"), "utf8"), MODELS);
  assert.deepEqual(readdirSync(workDir).sort(), ["auth.json", "models.json", "settings.json"]);
  assert.equal(readFileSync(join(workDir, "settings.json"), "utf8"), "{}");
});

test("a work console opens again beside pi's empty auth.json, and not beside a sign-in", { timeout: TEST_LIMIT_MS }, async () => {
  configure("work");
  const auth = join((await open(gatewayed)).agent, "auth.json");
  try {
    writeFileSync(auth, "{}");
    await open(gatewayed);
    for (const [i, text] of [AUTH, "", "[]"].entries()) {
      writeFileSync(auth, text);
      const { address } = await hc.run({
        name: `beside${i}`,
        cwd: gatewayed,
        labels: {},
        command: { argv: [process.execPath, cli, "console"] },
        env: environment,
      });
      assert.equal((await finished(address)).exit_code, 1, text);
      assert.match((await hc.read(address, 50)).replace(/\s+/g, " "), /is a sign-in beside the gateway/);
    }
  } finally {
    rmSync(auth, { force: true });
  }
});

test("the route's models follow the side and the console settings", async () => {
  const signedIn = { env: {}, secretEnv: {}, piSignInDir: signIn };
  const work = {
    env: { ANTHROPIC_BASE_URL: GATEWAY },
    secretEnv: { ANTHROPIC_AUTH_TOKEN: "tok" },
    piSignInDir: workDir,
    piModels: { default: "anthropic/claude-test", foreman: "anthropic/claude-lead" },
  };
  const route = async (side: "personal" | "work", set?: UserConfig["console"]) => {
    const config: UserConfig = {
      side,
      factories: [],
      trees: [],
      maxWorkers: 3,
      allowance: { claude: { slowPercent: 80, holdPercent: 95 } },
      accounts: { personal: signedIn, work },
      secrets: { tok: { command: ["/bin/echo", "sesame"] } },
      ...(set && { console: set }),
    };
    return (await consoleRoute(config, side)).route;
  };
  const chosen = async (side: "personal" | "work", set?: UserConfig["console"]) => {
    const found = await route(side, set);
    assert.ok(found.kind !== "none", JSON.stringify(found));
    return [found.model, found.models];
  };
  const reason = async (side: "personal" | "work", set: UserConfig["console"]) => {
    const found = await route(side, set);
    assert.ok(found.kind === "none", JSON.stringify(found));
    return found.reason;
  };

  const extra = "openai-codex/extra";
  assert.deepEqual(await chosen("personal"), [astra, [astra, sol]]);
  assert.deepEqual(await chosen("personal", { defaultModel: extra }), [extra, [astra, sol, extra]]);
  assert.deepEqual(await chosen("personal", { defaultModel: sol, allowedModels: [sol] }), [sol, [sol]]);
  assert.match(await reason("personal", { defaultModel: "anthropic/x" }), /^console\.defaultModel names "anthropic\/x"/);
  assert.match(await reason("personal", { allowedModels: [astra, "a/b"] }), /^console\.allowedModels names "a\/b"/);

  const [base, lead] = ["anthropic/claude-test", "anthropic/claude-lead"];
  assert.deepEqual(await chosen("work"), [lead, [base, lead]]);
  assert.deepEqual(await chosen("work", { defaultModel: base, allowedModels: [base] }), [base, [base]]);
  for (const set of [{ defaultModel: "anthropic/other" }, { allowedModels: [lead, "anthropic/other"] }]) {
    assert.match(await reason("work", set), /"anthropic\/other".*accounts\.work\.piModels.*only narrows/);
  }

  assert.match(await reason("personal", { allowedModels: [sol] }), /gpt-6\.3-astra.*set console\.defaultModel to one of/);
  assert.match(await reason("work", { allowedModels: [base] }), /claude-lead.*set console\.defaultModel to one of/);
});

test("without a side, or without a sign-in, the console opens with no model", { timeout: TEST_LIMIT_MS }, async () => {
  configure(undefined);
  const unsided = await open(repo);
  assert.equal(unsided.binding.route.kind, "none");
  assert.ok(!unsided.args.includes("--model"));
  assert.ok(unsided.args.includes("--no-builtin-tools"));
  assert.equal(unsided.value("--tools"), `${TOOLS.join(",")},delegate`);
  assert.equal(unsided.value("--append-system-prompt"), GUIDANCE);
  assert.ok(!existsSync(join(unsided.agent, "auth.json")));

  configure("personal");
  rmSync(join(signIn, "auth.json"));
  const signedOut = await open(repo);
  writeFileSync(join(signIn, "auth.json"), AUTH);
  assert.ok(signedOut.binding.route.kind === "none" && signedOut.binding.route.reason.includes("/login"));
});

test("a changed churn on PATH or a changed shim changes the fingerprint", { timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  const { binding, env } = await open(repo);
  assert.equal(fingerprint(binding, env.PATH), binding.fingerprint);
  const elsewhere = mkdtempSync(join(root, "bin-"));
  writeFileSync(join(elsewhere, "churn"), "#!/bin/sh\n");
  chmodSync(join(elsewhere, "churn"), 0o755);
  assert.notEqual(fingerprint(binding, `${elsewhere}${delimiter}${env.PATH}`), binding.fingerprint);
  appendFileSync(binding.churn, "# changed\n");
  assert.notEqual(fingerprint(binding, env.PATH), binding.fingerprint);
});

test("with no churn on PATH the fingerprint holds, and changes with one that appears or with the shim", () => {
  const { binding } = bound(personal);
  const empty = mkdtempSync(join(root, "bin-"));
  const without = fingerprint(binding, empty);
  assert.equal(fingerprint(binding, empty), without);
  const elsewhere = mkdtempSync(join(root, "bin-"));
  writeFileSync(join(elsewhere, "churn"), "#!/bin/sh\n");
  chmodSync(join(elsewhere, "churn"), 0o755);
  assert.notEqual(fingerprint(binding, `${elsewhere}${delimiter}${empty}`), without);
  appendFileSync(binding.churn, "# changed\n");
  assert.notEqual(fingerprint(binding, empty), without);
});

test("--continue takes only sessions of this checkout", { timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  const { sessions } = await open(repo);
  const session = (cwd: string) => `${JSON.stringify({ type: "session", id: "s", cwd })}\n`;
  writeFileSync(join(sessions, "own.jsonl"), session(repo));
  assert.equal((await open(repo, "--continue")).args.at(-1), "--continue");
  for (const text of [session(same), "not json\n", ""]) {
    writeFileSync(join(sessions, "foreign.jsonl"), text);
    assert.throws(() => assertOwnSessions(sessions, repo), /is not a session of/);
  }
  rmSync(sessions, { recursive: true });
});

test("what is not a registered main checkout is refused, and so are a pipe and other words", () => {
  configure("personal");
  refused(repo, /needs a terminal/);
  for (const word of ["start", "stop", "status"]) refused(repo, new RegExp(`\\./${word}`), word);
  refused(repo, /^usage:/, repo, "more");
  refused(repo, /^usage:/, "--json");

  const linked = join(root, "linked");
  git(repo, "worktree", "add", "-q", linked);
  refused(linked, new RegExp(`main checkout: run it in ${repo}`));

  configure("personal", [{ path: join(root, "moved-away") }]);
  refused(repo, /is not registered/);
  configure(undefined, []);
  refused(repo, /is not registered/);
  const home = { path: same, commit: git(same, "rev-parse", "HEAD") };
  configure("personal", [{ path: repo, home }, { path: repo }] as { path: string }[]);
  refused(repo, /Two entries/);
});

test("without the request guard, no console starts", () => {
  const assets = mkdtempSync(join(root, "assets-"));
  assert.throws(() => assertGuardBuilt(assets), /no request guard/);
  writeFileSync(join(assets, "attach.ts"), "");
  assertGuardBuilt(assets);
});

const METHODS = ["stream", "streamSimple", "fetchDeferred", "cancelDeferred", "generateImages", "classify"] as const;
const PERSONAL_URL = "https://codex.example.invalid";
const APIS = ["openai-completions", "anthropic-messages"];

/** A console bound in throwaway folders, with stand-ins for Pi and its providers that count what is sent. */
function bound(route: Binding["route"], sessionCwd?: string, outage?: Error) {
  const dir = mkdtempSync(join(root, "bound-"));
  const sessions = join(dir, "sessions");
  const draft = join(dir, "draft");
  for (const folder of [sessions, draft]) mkdirSync(folder);
  writeFileSync(join(draft, "extension.ts"), "// one\n");
  const snapshot = join(dir, extensionFiles(draft).hash);
  mkdirSync(snapshot);
  writeFileSync(join(snapshot, "extension.ts"), "// one\n");
  writeFileSync(join(dir, "config.yaml"), "side: personal\n");
  writeFileSync(join(dir, "churn"), "#!/bin/sh\n");
  const parts: Omit<Binding, "fingerprint"> = {
    repo, factory: "t", account: "personal", side: "personal", route,
    config: dir, state: dir, churn: join(dir, "churn"), sessions, snapshot,
  };
  const binding: Binding = { ...parts, fingerprint: fingerprint(parts) };

  const sent: string[] = [];
  const stand = (id: string, baseUrl: string, auth: Provider["auth"]): Provider => ({
    id,
    name: id,
    auth,
    getModels: () => [{ provider: id, id: "gpt-test", baseUrl }, { provider: id, id: "other", baseUrl }],
    ...Object.fromEntries(METHODS.map((method) => [method, () => {
      sent.push(`${id}.${method}`);
      if (outage) throw outage;
      return "sent";
    }])),
  });
  const key: Provider["auth"]["apiKey"] = { name: "key", resolve: async (input) => input.credential ?? "from the environment" };
  const builtins = [
    stand("openai-codex", PERSONAL_URL, {
      apiKey: key,
      oauth: { isSubscription: true, refresh: () => Promise.reject(new Error("refresh failed")) } as { isSubscription: boolean },
    }),
    stand("anthropic", "https://api.anthropic.com", { apiKey: key, oauth: { isSubscription: true } }),
  ];

  const providers = new Map<string, Provider>();
  const handlers = new Map<string, (event: any, ctx: Context) => any>();
  const commands: string[] = [];
  const pi: Pi = {
    registerProvider: (provider) => void providers.set(provider.id, provider),
    registerTool: () => {},
    registerCommand: (name) => void commands.push(name),
    on: (event, handler) => void handlers.set(event, handler),
    exec: async () => ({
      code: 0, stderr: "", killed: false,
      stdout: JSON.stringify({
        repo, orders: [], requests: [], homePatches: [],
        outbox: { store: null, cursor: 0, events: [], more: false, reset: false },
      }),
    }),
  };
  process.env.CHURN_CONSOLE = JSON.stringify(binding);
  try {
    attach(pi, builtins, APIS, { truncateToWidth: (text) => text, wrapTextWithAnsi: (text) => [text] });
  } finally {
    delete process.env.CHURN_CONSOLE;
  }

  const shown: string[] = [];
  const context = (model?: Model): Context => ({
    mode: "tui",
    model,
    ui: {
      notify: (message) => void shown.push(message),
      setWidget: (_key, content) => void shown.push(...(Array.isArray(content) ? content : content().render(200))),
      select: async () => "Close",
      confirm: async () => false,
      input: async () => undefined,
      editor: async () => undefined,
      custom: async () => undefined,
    },
    sessionManager: { getSessionId: () => "s", getBranch: () => [] },
  });
  const session = join(sessions, "s.jsonl");
  writeFileSync(session, `${JSON.stringify({ type: "session", id: "s", cwd: sessionCwd ?? repo })}\n`);
  return { binding, dir, sessions, session, sent, providers, handlers, commands, shown, context };
}

const personal: Binding["route"] = { kind: "personal", model: codex, models: [codex] };
const approvedModel = { provider: "openai-codex", id: "gpt-test", baseUrl: PERSONAL_URL };

/** Calls every request method of the registered provider of `model`, and counts what got through. */
function tryAll(console: ReturnType<typeof bound>, model: Model) {
  const provider = console.providers.get(model.provider)!;
  for (const method of METHODS) {
    try {
      provider[method]?.(model);
    } catch (error) {
      assert.match((error as Error).message, /^churn console:/);
    }
  }
  return console.sent.splice(0).length;
}

test("an approved request reaches the base once, and no other provider", () => {
  const console = bound(personal);
  assert.equal(console.providers.get("openai-codex")!.stream!(approvedModel), "sent");
  assert.deepEqual(console.sent, ["openai-codex.stream"]);
  assert.deepEqual([...console.providers.keys()], ["openai-codex", "anthropic", "google-ai-ultra"]);
});

test("every request method sends nothing for another provider, model or address", () => {
  const console = bound(personal);
  assert.equal(tryAll(console, approvedModel), METHODS.length);
  assert.equal(tryAll(console, { ...approvedModel, id: "other" }), 0);
  assert.equal(tryAll(console, { ...approvedModel, baseUrl: "https://elsewhere.invalid" }), 0);
  assert.equal(tryAll(console, { provider: "anthropic", id: "gpt-test", baseUrl: "https://api.anthropic.com" }), 0);
  assert.equal(tryAll(console, { provider: "google-ai-ultra", id: "gpt-test" }), 0);
  assert.deepEqual(console.providers.get("anthropic")!.getModels(), []);
});

test("only the read-only tools run", () => {
  const console = bound(personal);
  const call = (toolName: string) => console.handlers.get("tool_call")!({ toolName }, console.context(approvedModel));
  for (const name of ["bash", "write", "edit", "unknown"]) assert.equal(call(name).block, true, name);
  for (const name of TOOLS) assert.equal(call(name), undefined, name);
});

test("a changed config or shim, and no route, send nothing", () => {
  for (const change of ["config.yaml", "churn"]) {
    const console = bound(personal);
    appendFileSync(join(console.dir, change), "# changed\n");
    assert.equal(tryAll(console, approvedModel), 0, change);
    assert.deepEqual(console.handlers.get("input")!({}, console.context(approvedModel)), { action: "handled" });
  }
  const none = bound({ kind: "none", reason: "no side is declared" });
  assert.equal(tryAll(none, approvedModel), 0);
  assert.deepEqual(none.handlers.get("input")!({}, none.context()), { action: "handled" });
  assert.deepEqual(none.shown, ["churn: no inference: no side is declared"]);
});

test("every allowed model sends, and a restored model that is not allowed sends nothing", () => {
  const console = bound({ kind: "personal", model: codex, models: [codex, "openai-codex/other"] });
  const second = { ...approvedModel, id: "other" };
  const stranger = { ...approvedModel, id: "stranger" };
  const events = (model: Model) => [
    console.handlers.get("input")!({}, console.context(model)),
    console.handlers.get("session_before_compact")!({}, console.context(model)),
    console.handlers.get("session_before_tree")!({ preparation: { userWantsSummary: true } }, console.context(model)),
  ];
  assert.equal(tryAll(console, second), METHODS.length);
  assert.deepEqual(events(second), [undefined, undefined, undefined]);
  assert.equal(tryAll(console, stranger), 0);
  assert.deepEqual(events(stranger), [{ action: "handled" }, { cancel: true }, { cancel: true }]);

  console.shown.length = 0;
  console.handlers.get("model_select")!({ model: stranger }, console.context(stranger));
  assert.match(console.shown.join("\n"), /stranger is not one of this console's models: .*\/model/);

  appendFileSync(join(console.dir, "config.yaml"), "# changed\n");
  assert.equal(tryAll(console, approvedModel), 0);
  assert.equal(tryAll(console, second), 0);
});

test("an allowed model that this Pi does not list has its own message", async () => {
  const absent = { ...approvedModel, id: "absent" };
  const console = bound({ kind: "personal", model: codex, models: [codex, "openai-codex/absent"] });
  assert.equal(tryAll(console, absent), 0);
  console.handlers.get("input")!({}, console.context(absent));
  assert.match(console.shown.join("\n"), /allowed but not in this Pi's model catalog: update `pi`/);
  console.shown.length = 0;
  await console.handlers.get("session_start")!({}, console.context(approvedModel));
  assert.match(console.shown.join("\n"), /allowed: .*openai-codex\/absent \(not in this Pi's catalog\)/);
});

test("a refused request at the provider is explained, and nothing is sent again", () => {
  const console = bound(personal);
  const end = (message: object) => console.handlers.get("message_end")!({ message }, console.context(approvedModel));
  end({ role: "assistant", stopReason: "error", errorMessage: "403 Forbidden" });
  assert.match(console.shown.join("\n"), /nothing was sent to another model: sign in again/);
  console.shown.length = 0;
  end({ role: "assistant", stopReason: "error", errorMessage: "ECONNREFUSED" });
  end({ role: "assistant", stopReason: "stop" });
  end({ role: "user" });
  assert.deepEqual(console.shown, []);
  assert.deepEqual(console.sent, []);
});

test("a personal console resolves no API key, and a failed refresh sends nothing", async () => {
  const console = bound(personal);
  const provider = console.providers.get("openai-codex")!;
  // The order of pi-ai's `resolveProviderAuth`: a stored credential owns the provider, and a request follows only
  // when the method of its type resolves it.
  const send = async (stored: { type: "api_key" } | { type: "oauth"; expired: boolean }) => {
    const oauth = provider.auth.oauth as { refresh(): Promise<void> } | undefined;
    if (stored.type === "api_key" ? !provider.auth.apiKey : !oauth) return;
    if (stored.type === "oauth" && stored.expired) await oauth!.refresh();
    provider.stream!(approvedModel);
  };
  await send({ type: "api_key" });
  await assert.rejects(send({ type: "oauth", expired: true }), /refresh failed/);
  assert.deepEqual(console.sent, []);
  await send({ type: "oauth", expired: false });
  assert.deepEqual(console.sent, ["openai-codex.stream"]);
});

test("a work console resolves only the gateway's token, for the bound models at the gateway", async () => {
  const console = bound({
    kind: "work", model: "anthropic/gpt-test", models: ["anthropic/gpt-test"], baseUrl: GATEWAY,
  });
  const { auth } = console.providers.get("anthropic")!;
  assert.equal(auth.oauth, undefined);
  const resolve = (token?: string, key?: string) =>
    auth.apiKey!.resolve({ ctx: { env: async () => token }, credential: key === undefined ? undefined : { key } });
  assert.equal(await resolve(undefined, "stored"), undefined);
  assert.equal(await resolve("sesame", "stored"), "from the environment");
  const model = { provider: "anthropic", id: "gpt-test", baseUrl: `${GATEWAY}/` };
  assert.equal(tryAll(console, model), METHODS.length);
  assert.equal(tryAll(console, { ...model, baseUrl: "https://api.anthropic.com" }), 0);
  assert.equal(tryAll(console, approvedModel), 0);
});

test("a gateway outage is an error, and no other provider is called", () => {
  const console = bound(personal, undefined, new Error("ECONNREFUSED"));
  assert.throws(() => console.providers.get("openai-codex")!.stream!(approvedModel), /ECONNREFUSED/);
  assert.deepEqual(console.sent, ["openai-codex.stream"]);
});

test("opening shows the floor and makes no provider call", async () => {
  const console = bound(personal);
  await console.handlers.get("session_start")!({}, console.context(approvedModel));
  assert.ok(console.shown.includes("waiting 0 · running 0 · asked 0"), console.shown.join("\n"));
  assert.ok(console.shown.includes("model: openai-codex/gpt-test"));
  assert.deepEqual(console.commands, ["churn"]);
  assert.deepEqual(console.sent, []);
});

test("foreign and unreadable sessions, and a changed snapshot, are not switched to", () => {
  const console = bound(personal);
  const to = (event: object) => console.handlers.get("session_before_switch")!(event, console.context());
  assert.equal(to({ reason: "resume", targetSessionFile: console.session }), undefined);
  assert.equal(to({ reason: "new" }), undefined);
  const outside = join(console.dir, "outside.jsonl");
  writeFileSync(outside, readFileSync(console.session));
  const broken = join(console.sessions, "broken.jsonl");
  writeFileSync(broken, "not json\n");
  const foreign = bound(personal, same);
  assert.deepEqual(
    foreign.handlers.get("session_before_switch")!({ reason: "resume", targetSessionFile: foreign.session }, foreign.context()),
    { cancel: true },
  );
  for (const file of [outside, broken, join(console.sessions, "missing.jsonl")]) {
    assert.deepEqual(to({ reason: "resume", targetSessionFile: file }), { cancel: true }, file);
  }
  writeFileSync(join(console.binding.snapshot, "extension.ts"), "// two\n");
  assert.deepEqual(to({ reason: "new" }), { cancel: true });
  assert.deepEqual(console.handlers.get("session_before_fork")!({}, console.context()), { cancel: true });
});

test("without a console to bind to, the extension registers nothing", () => {
  const touched = () => assert.fail("the extension registered something");
  attach({ registerProvider: touched, registerCommand: touched, on: touched, registerTool: touched, exec: touched }, [], [], { truncateToWidth: touched, wrapTextWithAnsi: touched });
});

test("a provider that models.json adds is replaced by one that refuses, before it can be used", () => {
  // Pi sends a model past a provider that does not list its API.
  for (const provider of bound(personal).providers.values()) assert.deepEqual(provider.chatApis, APIS, provider.id);
  const added = { provider: "added", id: "m", baseUrl: "https://added.invalid" };
  const events: [string, object][] = [
    ["model_select", { model: added }],
    ["session_start", {}],
    ["session_tree", {}],
    ["session_before_compact", {}],
    ["session_before_tree", { preparation: { userWantsSummary: false } }],
    ["input", {}],
  ];
  for (const [event, payload] of events) {
    const console = bound(personal);
    console.handlers.get(event)!(payload, console.context(added));
    const provider = console.providers.get("added")!;
    assert.deepEqual([provider.chatApis, provider.imageApis, provider.classifierApis], [APIS, APIS, APIS], event);
    assert.equal(tryAll(console, added), 0, event);
  }
});

test("compaction and a branch summary are cancelled when inference is withheld", () => {
  const console = bound(personal);
  const compact = () => console.handlers.get("session_before_compact")!({}, console.context(approvedModel));
  const tree = (userWantsSummary: boolean) =>
    console.handlers.get("session_before_tree")!({ preparation: { userWantsSummary } }, console.context(approvedModel));
  assert.equal(compact(), undefined);
  assert.equal(tree(true), undefined);
  writeFileSync(join(console.dir, "config.yaml"), "side: work\n");
  assert.deepEqual(compact(), { cancel: true });
  assert.deepEqual(tree(true), { cancel: true });
  assert.equal(tree(false), undefined);
});

test("the real pi shows the floor and /churn", { skip: withoutPi, timeout: TEST_LIMIT_MS }, async (t) => {
  t.diagnostic(`pi ${spawnSync("pi", ["--version"], { encoding: "utf8" }).stdout.trim()}`);
  configure("personal");
  rmSync(join(signIn, "auth.json"));
  const { CHURN_PI: _, ...env } = environment;
  const { address } = await hc.run({
    name: "real-console",
    cwd: repo,
    labels: {},
    command: { argv: [process.execPath, cli, "console"] },
    env,
  });
  const screen = async (text: string) => {
    let last = "";
    try {
      await until(async () => (last = await hc.read(address, 200)).includes(text), text);
    } finally {
      t.diagnostic(last);
    }
  };
  try {
    await screen("waiting 0 · running 0 · asked 0");
    await hc.keys(address, [..."/churn", "enter"]);
    await screen("Refresh");
    await screen("Close");
    await hc.keys(address, ["escape"]);
    await hc.keys(address, [..."hello", "enter"]);
    await screen("churn: no inference");
    const sessions = join(consoleFolder(CHURN_STATE_DIR!, repo), "sessions");
    for (const name of readdirSync(sessions, { recursive: true, encoding: "utf8" })) {
      if (name.endsWith(".jsonl")) assert.doesNotMatch(readFileSync(join(sessions, name), "utf8"), /"role":"assistant"/);
    }
  } finally {
    await hc.kill(address);
    writeFileSync(join(signIn, "auth.json"), AUTH);
  }
});

/** `churn console` with the real pi, and what the owner sees and presses in it. */
async function realConsole(name: string, cwd: string, ...args: string[]) {
  const { CHURN_PI: _, ...env } = environment;
  const { address } = await hc.run({
    name,
    cwd,
    labels: {},
    command: { argv: [process.execPath, cli, "console", ...args] },
    env,
  });
  let last = "";
  const screen = async (found: (shown: string) => boolean, what: string) => {
    try {
      // The terminal wraps lines, so all white space counts as one space.
      await until(async () => found(last = (await hc.read(address, 60)).replace(/\s+/g, " ")), what);
    } catch (error) {
      throw new Error(`${(error as Error).message}; the screen: ${last}`);
    }
  };
  const shows = (text: string) => screen((shown) => shown.includes(text), text);
  const press = (...keys: string[]) => hc.keys(address, keys);
  const type = (text: string) => press(...[...text].map((key) => (key === " " ? "space" : key)));
  /** Enter only once the screen shows the line as typed, so that nothing else is ever submitted as a prompt. */
  const submit = async (line: string) => {
    await type(line);
    await shows(line);
    await press("enter");
  };
  /** Selects a model in the picker of `/model`, which opens on the allowed ones. Tab shows all. */
  const select = async (id: string, seen: string, all = false) => {
    // What is typed next must reach the picker and never the editor, so an earlier picker must be gone first.
    await screen((shown) => !shown.includes("Scope:"), "no picker");
    await submit("/model");
    await shows("Scope:");
    if (all) await press("tab");
    await type(id);
    await press("enter");
    await shows(seen);
  };
  /** Submits a prompt that must not be sent. Pi would show a sent one in the transcript. */
  const withheld = async (line: string, why: string) => {
    await submit(line);
    await screen((shown) => !shown.includes(line) && shown.includes(`churn: no inference: ${why}`), `${line} to be refused`);
    // Time for a request to arrive, if there were one.
    await delay(2_000);
  };
  return { screen, shows, press, submit, select, withheld, kill: () => hc.kill(address) };
}

test("the real pi opens a personal console on Astra and switches to Sol", { skip: withoutPi, timeout: TEST_LIMIT_MS }, async () => {
  configure("personal");
  // Made up, and not expired, so that pi does not try to refresh it. No prompt is ever submitted here: it would go to
  // the live service.
  writeFileSync(join(signIn, "auth.json"), JSON.stringify({
    "openai-codex": {
      type: "oauth", access: "made-up", refresh: "made-up", expires: Date.now() + 86_400_000, accountId: "made-up",
    },
  }));
  const pi = await realConsole("real-personal", repo);
  try {
    await pi.shows(`model: ${astra}`);
    // The widget is drawn again every 15 seconds.
    await pi.select("gpt-6.2-sol", `model: ${sol}`);
    await pi.select("gpt-6-luna", "churn: no inference: openai-codex/gpt-6-luna is not one of this console's models", true);
  } finally {
    await pi.kill();
    writeFileSync(join(signIn, "auth.json"), AUTH);
  }
});

/** A local Anthropic server that gives the next scripted reply to each request, and keeps what was asked. */
async function scriptedServer() {
  const requests: { tools?: { name: string }[]; messages: unknown[] }[] = [];
  const replies: (string | [tool: string, input: object][])[] = [];
  let calls = 0;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    requests.push(JSON.parse(body));
    const reply = replies.shift() ?? "nothing is scripted";
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event: { type: string; [key: string]: unknown }) =>
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const usage = { input_tokens: 1, output_tokens: 1 };
    send({
      type: "message_start",
      message: {
        id: `m${requests.length}`, type: "message", role: "assistant", model: "claude-test", content: [],
        stop_reason: null, stop_sequence: null, usage,
      },
    });
    const blocks = typeof reply === "string"
      ? [[{ type: "text", text: "" }, { type: "text_delta", text: reply }]]
      : reply.map(([name, input]) => [
        { type: "tool_use", id: `call_${++calls}`, name, input: {} },
        { type: "input_json_delta", partial_json: JSON.stringify(input) },
      ]);
    for (const [index, [content_block, delta]] of blocks.entries()) {
      send({ type: "content_block_start", index, content_block });
      send({ type: "content_block_delta", index, delta });
      send({ type: "content_block_stop", index });
    }
    const stop_reason = typeof reply === "string" ? "end_turn" : "tool_use";
    send({ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage });
    send({ type: "message_stop" });
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, replies, server };
}

/** A work console with the real pi, whose gateway is a local server, in a checkout with one committed note. */
async function workConsole(name: string) {
  const checkout = project(join(root, name), "work");
  const note = join(checkout, "note.txt");
  writeFileSync(note, "synthetic note\n");
  git(checkout, "add", "note.txt");
  git(checkout, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "n");

  const { url, requests, replies, server } = await scriptedServer();
  configure("work", [{ path: checkout }], url);
  writeFileSync(join(workDir, "models.json"), JSON.stringify({
    providers: {
      anthropic: { baseUrl: url, api: "anthropic-messages", models: [{ id: "claude-test" }, { id: "claude-other" }] },
    },
  }));
  const pi = await realConsole(name, checkout);
  /** One prompt of the owner, with the replies that answer it. */
  const turn = async (prompt: string, ...scripted: typeof replies) => {
    replies.push(...scripted);
    await pi.submit(prompt);
    await pi.shows(scripted.at(-1) as string);
  };
  const close = () => {
    server.close();
    writeFileSync(join(workDir, "models.json"), MODELS);
  };
  return { checkout, note, url, requests, pi, turn, close };
}

const approved = "anthropic/claude-test";

test("the real pi reads, and applies only the chosen patch", { skip: withoutPi, timeout: TEST_LIMIT_MS }, async () => {
  const { checkout, note, requests, pi, turn, close } = await workConsole("real-edit");
  const menu = async () => {
    await pi.submit("/churn");
    await pi.shows("Refresh");
  };
  const backToMenu = (from: string) =>
    pi.screen((shown) => !shown.includes(from) && shown.includes("Refresh"), `the menu after ${from}`);
  /** Proposes a change of the note, and goes to the choice about its patch. */
  const review = async (next: string, answer: string) => {
    const edits = [{ path: "note.txt", old: "synthetic note", new: next }];
    await turn("propose", [["propose_edit", { summary: "one change", edits }]], answer);
    assert.equal(readFileSync(note, "utf8"), "synthetic note\n");
    await menu();
    await pi.shows("Return to read-only");
    // `Review direct edit` is second, after `New request`.
    await pi.press("down");
    await pi.press("enter");
    await pi.shows("enter next");
    await pi.press("enter");
    await pi.shows("Cancel: change nothing");
  };
  try {
    await pi.shows(`model: ${approved}`);

    await turn("read", [["read", { path: "note.txt" }]], "first answer");
    assert.deepEqual(requests[0]!.tools!.map(({ name }) => name).sort(), [...TOOLS].sort());
    assert.match(JSON.stringify(requests.at(-1)!.messages), /synthetic note/);

    await turn("write", [
      ["bash", { command: "touch made-by-bash" }],
      ["write", { path: "made-by-write", content: "x" }],
    ], "second answer");
    assert.equal(git(checkout, "status", "--porcelain"), "");

    await review("cancelled change", "third answer");
    // Cancel is first.
    await pi.press("enter");
    await backToMenu("Cancel: change nothing");
    await pi.screen(
      (shown) => shown.includes("assistant: read-only") && !shown.includes("Return to read-only"),
      "the console to be read-only after Cancel",
    );
    await pi.press("escape");
    assert.equal(git(checkout, "status", "--porcelain"), "");

    await review("applied change", "synthetic request text");
    await pi.press("down");
    await pi.press("enter");
    await pi.shows("applied: note.txt changed");
    await backToMenu("Cancel: change nothing");
    await pi.press("escape");
    assert.equal(readFileSync(note, "utf8"), "applied change\n");
    assert.equal(git(checkout, "status", "--porcelain"), "M note.txt");
    await pi.shows("assistant: read-only");

    await menu();
    await pi.press("enter");
    await pi.shows("Where is the text?");
    // From the assistant's last message is third.
    await pi.press("down");
    await pi.press("down");
    await pi.press("enter");
    await pi.shows("sent as external text");
    await pi.shows("synthetic request text");
    await pi.press("escape");
    await backToMenu("sent as external text");
    await pi.press("escape");
    const floor = spawnSync(process.execPath, [cli, "driver-floor", "--repo", checkout, "--json"], {
      cwd: checkout, env: { ...process.env }, encoding: "utf8",
    });
    assert.equal(floor.status, 0, floor.stderr);
    assert.deepEqual(JSON.parse(floor.stdout).requests, []);
  } finally {
    await pi.kill();
    close();
  }
});

test("the real pi sends nothing to an unapproved model or another address, also on resume", { skip: withoutPi, timeout: TEST_LIMIT_MS }, async () => {
  const { checkout, url, requests, turn, close, ...first } = await workConsole("real-route");
  let { pi } = first;
  const elsewhere = await scriptedServer();
  try {
    await pi.shows(`model: ${approved}`);
    // Without an answer there is no session to continue.
    await turn("read", "first answer");

    const unapproved = "anthropic/claude-other";
    const refusal = `${unapproved} is not one of this console's models`;
    await pi.select("claude-other", `churn: no inference: ${refusal}`, true);
    const asked = requests.length;
    await pi.withheld("unapproved prompt", refusal);
    assert.equal(requests.length, asked);

    await pi.kill();
    pi = await realConsole("real-route-continued", checkout, "--continue");
    await pi.shows("first answer");
    await pi.shows(`model: ${approved}`);
    await delay(2_000);
    assert.equal(requests.length, asked);

    await pi.select("claude-other", `churn: no inference: ${refusal}`, true);
    await pi.withheld("resumed prompt", refusal);
    assert.equal(requests.length, asked);

    // The console's own copy now leads to another server, which `/model` reads again.
    const models = join(consoleFolder(CHURN_STATE_DIR!, checkout), "work", "models.json");
    writeFileSync(models, readFileSync(models, "utf8").replace(url, elsewhere.url));
    const changed = "Churn changed since this console started";
    await pi.select("claude-test", `churn: no inference: ${changed}`);
    await pi.withheld("rerouted prompt", changed);
    assert.deepEqual([requests.length, elsewhere.requests.length], [asked, 0]);
  } finally {
    await pi.kill();
    elsewhere.server.close();
    close();
  }
});

test("a role's arguments are what they were", () => {
  const role = { instructions: "i", harness: { type: "pi", model: "a/b" } } as Role;
  const args = piArgs(role, { slug: "s", merge: false } as ForemanContext, "/sessions", "/agent", "p");
  const sessionId = args[args.indexOf("--session-id") + 1]!;
  assert.match(sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(args.filter((arg) => !arg.endsWith("foreman.ts")), [
    "--mode", "json", "-p", "--no-extensions", "-e", "--no-builtin-tools", "--tools", "add_task,start_attempt,block,feedback",
    "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-context-files", "--no-approve", "--offline",
    "--system-prompt", "i", "--append-system-prompt", "", "--model", "a/b",
    "--agent-dir", "/agent", "--session-dir", "/sessions", "--session-id", sessionId, "p",
  ]);
});
