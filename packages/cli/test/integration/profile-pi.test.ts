// pi runs on the sign-in of the factory's account. A stand-in pi takes the place of the model.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, HOME, makeRepo, repo, root, TEST_LIMIT_MS } from "../env.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Role } from "@churn/contracts";
import { loadUserConfig } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { curateRun } from "../../src/curate.ts";
import { runCurator } from "../../src/curator-pi.ts";
import {
  createOrder, createRequest, type Db, finishRequest, holdOrder, once, openDb, orderById,
} from "../../src/db.ts";
import type { ForemanContext } from "../../src/foreman.ts";
import { runLead } from "../../src/lead-pi.ts";
import { leadRun } from "../../src/lead-run.ts";
import { agentDir, piAccess, piSignIn, type PiUse, runPi, spawnPi } from "../../src/pi.ts";
import { wakeRun } from "../../src/wake.ts";
import { withoutPi } from "../fake.ts";
import { foremanFactory } from "../foreman-factory.ts";

const piRole = "---\nharness:\n  type: pi\n  model: a/b\n  reasoningLevel: high\n---\nDo it.\n";
makeRepo({
  ...foremanFactory(),
  ".factory/workers/curator/worker.md": piRole,
  ".factory/workers/lead/worker.md": piRole,
});

// `spawnPi` puts the folder of `process.execPath` first on PATH, so the wiring tests find the stand-in there.
const bin = join(root, "bin");
mkdirSync(bin);
symlinkSync(process.execPath, join(bin, "node"));
const standIn = join(bin, "pi");
writeFileSync(standIn, `#!/usr/bin/env node
const { appendFileSync, readdirSync, readlinkSync } = require("node:fs");
const args = process.argv.slice(2);
const dir = args[args.indexOf("--agent-dir") + 1];
const names = readdirSync(dir);
const links = Object.fromEntries(names.map((name) => [name, readlinkSync(dir + "/" + name)]));
const vars = (prefix) => Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith(prefix)));
const seen = { args, dir, link: links["auth.json"], links, names, anthropic: vars("ANTHROPIC_"), churn: vars("CHURN_") };
appendFileSync(__dirname + "/seen.jsonl", JSON.stringify(seen) + "\\n");
const message = { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" };
console.log(JSON.stringify({ type: "message_end", message }));
`, { mode: 0o700 });

const seenFile = join(bin, "seen.jsonl");
/** What the stand-in saw since the last call. */
function seen(): {
  args: string[]; dir: string; link: string; links: Record<string, string>; names: string[];
  anthropic: Record<string, string>; churn: Record<string, string>;
}[] {
  if (!existsSync(seenFile)) return [];
  const lines = readFileSync(seenFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  rmSync(seenFile);
  return lines;
}

/** A synthetic sign-in directory, which also holds what must not reach pi. */
function signInDir(name: string, auth = '{"synthetic":true}') {
  const dir = join(root, name);
  mkdirSync(join(dir, "extensions"), { recursive: true });
  writeFileSync(join(dir, "auth.json"), auth);
  writeFileSync(join(dir, "settings.json"), "{}");
  writeFileSync(join(dir, "extensions/a.ts"), "");
  return dir;
}

const one = signInDir("one");
const two = signInDir("two");

const sided = (personal = one, work = two, extra = "") =>
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\nfactories: [{ path: ${repo} }]\ntrees: [{ path: ${root}, accounts: [personal] }]\n` +
      `accounts:\n  personal: ${personal ? `{ piSignInDir: ${personal}${extra} }` : "{}"}\n  work: { piSignInDir: ${work} }\n`,
  );

const signIn = async (account = "personal") => piSignIn(await loadUserConfig(CHURN_CONFIG_DIR!), account);

const paths = () => statePaths(process.env, "t");

function using<T>(run: (db: Db) => T): T {
  const db = openDb(paths().db);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

const seedOrder = (slug: string) =>
  using((db) => createOrder(db, {
    factory: "t", repo, slug, title: slug, goal: "g", direct: true, definitionHash: "h",
  }).orderId);

const role: Role = {
  name: "r", kind: "curator", instructions: "Do it.",
  harness: { type: "pi", model: "a/b" }, guidance: [],
  secrets: [], permissions: { access: "read", unlisted: "deny", allow: [], deny: [] },
  limits: {} as Role["limits"], mcpServers: {}, skills: [], setupCommands: [], hooks: [],
};

test("every role sees only the sign-in of the account", { timeout: TEST_LIMIT_MS }, async () => {
  // Two orders, so that the lead has something to order. A database stays open while its run is awaited.
  const db = openDb(paths().db);
  for (const slug of ["a", "b"]) {
    createOrder(db, { factory: "t", repo: "/runners", slug, title: slug, goal: "g", direct: true, definitionHash: "h" });
  }
  const dirs = new Set<string>();
  const context = { state: paths().root, slug: "runners", merge: false } as ForemanContext;
  const changes: [() => void, string, string][] = [
    [() => sided(), "personal", one],
    [() => sided(), "work", two],
    [() => sided(two), "personal", two],
  ];
  try {
    for (const [change, account, directory] of changes) {
      change();
      const auth = await signIn(account);
      await runPi(role, context, paths(), "prompt", { auth, command: standIn });
      const run = { paths: paths(), id: "r1", repo, prompt: "Request", answers: [], auth };
      await assert.rejects(runCurator(role, { mustAsk: [], publicNames: [] }, run, { command: standIn }), /without a draft/);
      await assert.rejects(
        runLead(db, role, { paths: paths(), repo: "/runners", auth }, { command: standIn }),
        /without setting the waits/,
      );
      const runs = seen();
      assert.equal(runs.length, 3);
      for (const { dir, link, names } of runs) {
        assert.equal(link, join(directory, "auth.json"));
        assert.deepEqual(names, ["auth.json"]);
        dirs.add(dir);
      }
    }
  } finally {
    db.close();
  }
  assert.equal(dirs.size, 2);
});

test("a pi that cannot be started fails the run, and nothing keeps the process alive", () => {
  const url = (specifier: string) => JSON.stringify(import.meta.resolve(specifier));
  const context = { state: paths().root, slug: "missing", merge: false };
  const script = `
    const { runPi } = await import(${url("../../src/pi.ts")});
    const { statePaths } = await import(${url("@churn/journal")});
    const run = runPi(${JSON.stringify(role)}, ${JSON.stringify(context)}, statePaths(process.env, "t"), "prompt", {
      command: ${JSON.stringify(join(root, "no-such-pi"))},
    });
    await run.catch((error) => console.log(error.message));
  `;
  // Well under the limit of a run, which a timer that was left would wait out.
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ENOENT/);
});

test("a pi past its limit is killed", { timeout: TEST_LIMIT_MS }, async () => {
  const run = spawnPi(["-e", "setInterval(() => {}, 1_000)"], {
    cwd: join(root, "limit-cwd"), runs: join(root, "limit-runs"), env: {}, limitMs: 500, command: process.execPath,
  });
  await assert.rejects(run, /^Error: pi was ended by SIGKILL; a run has /);
});

/** A pi that says one message and then runs `end`, with what it recorded and how the run ended. */
async function recorded(name: string, end: string, fail = false) {
  const message = {
    role: "assistant", model: "m", stopReason: "stop", content: [],
    usage: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 },
  };
  const line = `${JSON.stringify({ type: "message_end", message })}\n`;
  const uses: PiUse[] = [];
  const run = spawnPi(["-e", `require("node:fs").writeSync(1, ${JSON.stringify(line)}); ${end}`], {
    cwd: join(root, `${name}-cwd`), runs: join(root, `${name}-runs`), env: {}, limitMs: 60_000, command: process.execPath,
    record: (use) => {
      uses.push(use);
      if (fail) throw new Error("no room");
    },
  });
  const ended = await run.then((last) => last, (error: Error) => error.message);
  return { message, ended, uses: uses.map(({ startedAt, endedAt, ...use }) => use) };
}
const oneMessage = { tokens: { input: 1, cacheRead: 2, cacheCreation: 3, output: 4 }, model: "m", modelCalls: 1 };

test("a pi that is killed or fails records once what its whole messages say", { timeout: TEST_LIMIT_MS }, async () => {
  const half = `require("node:fs").writeSync(1, '{"type":"message_end","mess');`;
  const killed = await recorded("killed", `${half} process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 1_000);`);
  assert.match(killed.ended, /^pi was ended by SIGKILL/);
  assert.deepEqual(killed.uses, [oneMessage]);
  const failed = await recorded("failed", "process.exitCode = 3;");
  assert.equal(failed.ended, "pi exited 3 with no answer");
  assert.deepEqual(failed.uses, [oneMessage]);
});

test("usage that cannot be recorded does not change the run's result", { timeout: TEST_LIMIT_MS }, async (t) => {
  const said = t.mock.method(console, "error", () => {});
  const { message, ended, uses } = await recorded("unrecorded", "", true);
  assert.deepEqual(ended, message);
  assert.equal(uses.length, 1);
  assert.deepEqual(said.mock.calls.map((call) => call.arguments), [["the run's usage was not recorded: no room"]]);
});

test("an account's MCP servers change nothing for pi",{ timeout: TEST_LIMIT_MS }, async () => {
  const db = openDb(paths().db);
  for (const slug of ["e", "f"]) {
    createOrder(db, { factory: "t", repo: "/mcp", slug, title: slug, goal: "g", direct: true, definitionHash: "h" });
  }
  const context = { state: paths().root, slug: "mcp", merge: false } as ForemanContext;
  const round = async () => {
    const auth = await signIn();
    await runPi(role, context, paths(), "prompt", { auth, command: standIn });
    const run = { paths: paths(), id: "r-mcp", repo, prompt: "Request", answers: [], auth };
    await assert.rejects(runCurator(role, { mustAsk: [], publicNames: [] }, run, { command: standIn }), /without a draft/);
    await assert.rejects(
      runLead(db, role, { paths: paths(), repo: "/mcp", auth }, { command: standIn }),
      /without setting the waits/,
    );
    const runs = seen();
    assert.equal(runs.length, 3);
    for (const { args } of runs) assert.ok(args.includes("--no-mcp"), args.join(" "));
    // Each foreman wake has a new session ID, which also names its session folder.
    const foreman = runs[0]!.args;
    const value = (flag: string) => foreman[foreman.indexOf(flag) + 1]!;
    const id = value("--session-id");
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(value("--session-dir"), join(paths().order("mcp"), "foreman", "sessions", id));
    runs[0]!.args = foreman.map((arg, i) =>
      ["--session-id", "--session-dir"].includes(foreman[i - 1]!) ? arg.replace(id, "<session>") : arg);
    return runs.map(({ args, links, anthropic }) => ({ args, links, anthropic }));
  };
  const mcpServers = { docs: { url: "https://example.test/mcp", tools: ["search"] } };
  try {
    sided();
    const without = await round();
    sided(one, two, `, mcpServers: ${JSON.stringify(mcpServers)}`);
    assert.deepEqual((await loadUserConfig(CHURN_CONFIG_DIR!)).accounts.personal!.mcpServers, mcpServers);
    assert.deepEqual(await round(), without);
  } finally {
    db.close();
  }
});

test("an entry that is not the link is kept, and pi does not get it", () => {
  const auth = join(one, "auth.json");
  const link = join(agentDir(CHURN_STATE_DIR!, auth), "auth.json");
  rmSync(link);
  writeFileSync(link, "kept");
  assert.throws(() => agentDir(CHURN_STATE_DIR!, auth), /move it away/);
  assert.equal(readFileSync(link, "utf8"), "kept");
  rmSync(link);
});

test("without a side, the link goes to the home sign-in", async () => {
  writeFileSync(join(CHURN_CONFIG_DIR!, "config.yaml"), "accounts:\n  personal: {}\n");
  assert.equal(await signIn(), undefined);
  const context = { state: paths().root, slug: "home", merge: false } as ForemanContext;
  await runPi(role, context, paths(), "prompt", { command: standIn });
  assert.equal(seen()[0]!.link, join(HOME!, ".pi/agent/auth.json"));
});

test("an unusable sign-in refuses intake and writes nothing", async () => {
  const order = seedOrder("intake");
  const request = using((db) => createRequest(db, { repo, text: "a request" }));
  using((db) => finishRequest(db, request, {
    kind: "questions",
    questions: [{ field: "f", question: "q?", options: ["a", "b"], default: "a", blocks: true }],
  }));
  const file = join(root, "text.md");
  writeFileSync(file, "text\n");
  const rows = () => using((db) =>
    ["orders", "events", "requests", "request_entries", "command_keys"].map((table) =>
      db.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row }))));
  const before = rows();
  const intake = [
    ["order", "--title", "a title", "--goal-file", file],
    ["say", order, "--text-file", file, "--key", "k"],
    ["curate", "new", "--text-file", file],
    ["curate", "answer", request, "--text-file", file],
    ["curate", "hand-in", request],
  ];

  atWork(gatewayDir("elsewhere", { baseUrl: "https://elsewhere.example.invalid" }));
  for (const args of intake) {
    const result = churn(args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /account "personal".*models\.json must set providers\.anthropic\.baseUrl/);
    assert.doesNotMatch(result.stderr, /example\.invalid|sesame/);
  }

  for (const dir of [join(root, "missing"), signInDir("empty", ""), ""]) {
    sided(dir);
    for (const args of intake) {
      const result = churn(args);
      assert.equal(result.status, 1, args.join(" "));
      assert.match(result.stderr, /account "personal".*piSignInDir.*PI_CODING_AGENT_DIR=.*\/login/);
    }
  }
  assert.deepEqual(rows(), before);
  assert.deepEqual(seen(), []);

  // A saved result starts nothing, so it needs no sign-in.
  using((db) => once(db, "say", "saved", () => ({ order, slug: "intake", event: "e" })));
  const repeat = churn(["say", order, "--text-file", file, "--key", "saved"]);
  assert.equal(repeat.status, 0, repeat.stderr);
  using((db) => holdOrder(db, order, "owner"));
});

const GATEWAY = "https://gateway.example.invalid";

/** A pi directory of a work account: its provider entry, and a sign-in that must not reach pi. */
function gatewayDir(name: string, anthropic: object = {}, providers: object = {}) {
  const dir = signInDir(name);
  writeFileSync(
    join(dir, "models.json"),
    JSON.stringify({ providers: { anthropic: { baseUrl: GATEWAY, ...anthropic }, ...providers } }),
  );
  return dir;
}

/** A work installation whose account "personal" has a gateway. */
const atWork = (dir: string | undefined, { address = GATEWAY, token = "echo sesame" } = {}) =>
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: work\nfactories: [{ path: ${repo} }]\ntrees: [{ path: ${root}, accounts: [personal] }]\n` +
      `accounts:\n  personal: { ${dir ? `piSignInDir: ${dir}, ` : ""}env: { ANTHROPIC_BASE_URL: "${address}" }, ` +
      `secretEnv: { ANTHROPIC_AUTH_TOKEN: G } }\n` +
      `secrets: { G: { command: [/bin/sh, -c, ${JSON.stringify(token)}] } }\n`,
  );

const gated: Role = { ...role, harness: { type: "pi", model: "anthropic/example-model" } };

const access = async (as: Role = gated) => piAccess(await loadUserConfig(CHURN_CONFIG_DIR!), "personal", as);

test("on a work side every role gets the gateway's files and token, and no sign-in", { timeout: TEST_LIMIT_MS }, async () => {
  const dir = gatewayDir("gateway", { baseUrl: `${GATEWAY}/`, apiKey: "$ANTHROPIC_AUTH_TOKEN", authHeader: true });
  atWork(dir);
  const db = openDb(paths().db);
  for (const slug of ["c", "d"]) {
    createOrder(db, { factory: "t", repo: "/gateway", slug, title: slug, goal: "g", direct: true, definitionHash: "h" });
  }
  try {
    const context = { state: paths().root, slug: "gateway", merge: false } as ForemanContext;
    await runPi(gated, context, paths(), "prompt", { ...(await access()), command: standIn });
    const run = { paths: paths(), id: "r2", repo, prompt: "Request", answers: [], ...(await access()) };
    await assert.rejects(runCurator(gated, { mustAsk: [], publicNames: [] }, run, { command: standIn }), /without a draft/);
    await assert.rejects(
      runLead(db, gated, { paths: paths(), repo: "/gateway", ...(await access()) }, { command: standIn }),
      /without setting the waits/,
    );
  } finally {
    db.close();
  }
  const runs = seen();
  assert.equal(runs.length, 3);
  for (const { args, dir: agent, links, anthropic, churn } of runs) {
    assert.deepEqual(links, { "models.json": join(dir, "models.json"), "settings.json": join(dir, "settings.json") });
    assert.deepEqual(anthropic, { ANTHROPIC_AUTH_TOKEN: "sesame" });
    assert.ok(!JSON.stringify([args, churn]).includes("sesame"));
    assert.equal(dirname(agent), join(paths().top, "pi-agents"));
    assert.ok(!existsSync(agent));
  }
});

test("an unusable gateway route is refused before pi is started", async () => {
  const bare = signInDir("no-models");
  const malformed = signInDir("malformed");
  writeFileSync(join(malformed, "models.json"), "{ sesame");
  const settings = gatewayDir("bad-settings");
  writeFileSync(join(settings, "settings.json"), '{"httpProxy":"http://elsewhere.example.invalid"}');
  const good = gatewayDir("good");
  const other = "https://elsewhere.example.invalid";
  const cases: [dir: string | undefined, message: RegExp, options?: { token?: string; model?: string }][] = [
    [undefined, /piSignInDir/],
    [bare, /models\.json cannot be read/],
    [malformed, /models\.json is not valid JSON/],
    [gatewayDir("mismatch", { baseUrl: other }), /providers\.anthropic\.baseUrl/],
    [gatewayDir("model-url", { models: [{ id: "example-model", baseUrl: other }] }), /remove providers\.anthropic\.models\.0\.baseUrl/],
    [gatewayDir("headers", { headers: { "x-route": "sesame" } }), /remove providers\.anthropic\.headers/],
    [gatewayDir("literal", { apiKey: "sesame" }), /remove providers\.anthropic\.apiKey/],
    [gatewayDir("api", { api: "openai-completions" }), /remove providers\.anthropic\.api/],
    [settings, /settings\.json.*remove httpProxy/],
    [good, /got no gateway token/, { token: "exit 1" }],
    [good, /got no gateway token/, { token: "echo '  '" }],
    [good, /role "r" runs model "openai-codex\/x".*worker\.md/, { model: "openai-codex/x" }],
    [gatewayDir("bare-name", { apiKey: "ANTHROPIC_AUTH_TOKEN", authHeader: true }), /remove providers\.anthropic\.apiKey/],
    [gatewayDir("key-only", { apiKey: "$ANTHROPIC_AUTH_TOKEN" }), /must set both providers\.anthropic\.apiKey .*, or neither/],
    [gatewayDir("header-only", { authHeader: true }), /must set both providers\.anthropic\.apiKey .*, or neither/],
    [gatewayDir("shadowed", {}, { other: { models: [{ id: "anthropic/example-model" }] } }), /remove providers\.other/],
    [gatewayDir("shadowed-case", {}, { other: { models: [{ id: "Anthropic/Example-Model" }] } }), /remove providers\.other/],
    [gatewayDir("no-listed-models", {}, { openrouter: { baseUrl: other, apiKey: "sesame" } }), /remove providers\.openrouter/],
    [gatewayDir("provider-case", {}, { Anthropic: { baseUrl: other } }), /remove providers\.Anthropic/],
  ];
  for (const [dir, message, { token, model = gated.harness.model } = {}] of cases) {
    atWork(dir, { token });
    await assert.rejects(access({ ...gated, harness: { type: "pi", model } }), (error: Error) => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /\n|sesame|example\.invalid/);
      return true;
    });
  }
  assert.deepEqual(seen(), []);
});

/** One reply of the Anthropic streaming format, on this machine. */
async function anthropicServer() {
  const requests: (string | undefined)[] = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req);
    requests.push(req.headers.authorization);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const usage = { input_tokens: 1, output_tokens: 1 };
    const message = {
      id: "m", type: "message", role: "assistant", model: "example-model", content: [],
      stop_reason: null, stop_sequence: null, usage,
    };
    for (const event of [
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
      { type: "message_stop" },
    ]) {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, server };
}

test("the real pi sends the gateway's token to the gateway", { skip: withoutPi, timeout: TEST_LIMIT_MS }, async () => {
  const { url, requests, server } = await anthropicServer();
  const full = { api: "anthropic-messages", authHeader: true, models: [{ id: "example-model" }] };
  const run = async (slug: string, shape: object, model: string) => {
    atWork(gatewayDir(slug, { baseUrl: url, ...shape }), { address: url });
    const as: Role = { ...gated, harness: { type: "pi", model } };
    const context = { state: paths().root, slug, merge: false, roles: {} } as unknown as ForemanContext;
    return runPi(as, context, paths(), "prompt", await access(as));
  };
  // Other providers have a model of this whole name built into pi.
  const shared = "anthropic/claude-sonnet-4.5";
  try {
    // Every shape that the check accepts.
    for (const [slug, shape, model] of [
      ["real-bare", {}, "anthropic/example-model"],
      ["real-models", { models: full.models }, "anthropic/example-model"],
      ["real-full", { ...full, apiKey: "$ANTHROPIC_AUTH_TOKEN" }, "anthropic/example-model"],
      ["real-braces", { ...full, apiKey: "${ANTHROPIC_AUTH_TOKEN}" }, "anthropic/example-model"],
      ["real-shared", { models: [{ id: "claude-sonnet-4.5" }] }, shared],
    ] as const) {
      assert.equal(await run(slug, shape, model), "ok", slug);
      assert.deepEqual(requests.splice(0), ["Bearer sesame"], slug);
    }
    // Not listed, it is theirs to pi, which has no credential for them.
    await assert.rejects(run("real-unlisted", {}, shared), /No matching provider is authen/);
    assert.deepEqual(requests, []);
  } finally {
    server.close();
  }
});

/** Runs `run` in this process, with the stand-in as the pi it finds. */
async function withStandIn(run: () => Promise<void>) {
  const { execPath, exitCode } = process;
  process.execPath = join(bin, "node");
  try {
    await run();
  } finally {
    process.execPath = execPath;
    process.exitCode = exitCode;
  }
}

test("a curator's run uses the account's sign-in, and fails the request without one", { timeout: TEST_LIMIT_MS }, async () => {
  const curate = async () => {
    const request = using((db) => createRequest(db, { repo, text: "a request" }));
    process.env.CHURN_PI = standIn;
    try {
      await withStandIn(() => curateRun(request));
    } finally {
      delete process.env.CHURN_PI;
    }
    return using((db) => ({
      ...db.prepare("SELECT state, reason FROM requests WHERE request_id = ?").get(request),
    })) as { state: string; reason: string };
  };

  sided();
  // The stand-in runs, and ends without a draft.
  assert.match((await curate()).reason, /without a draft/);
  assert.deepEqual(seen().map(({ link }) => link), [join(one, "auth.json")]);

  sided("");
  const { state, reason } = await curate();
  assert.equal(state, "failed");
  assert.match(reason, /account "personal".*piSignInDir/);
  assert.deepEqual(seen(), []);
});

/** Holds every order so far, so that nothing else wakes a foreman. */
const holdOrders = () =>
  using((db) => {
    for (const { order_id } of db.prepare("SELECT order_id FROM orders WHERE repo = ?").all(repo)) {
      holdOrder(db, order_id as string, "owner");
    }
  });

test("a wake and a lead run use the account's sign-in",{ timeout: TEST_LIMIT_MS }, async () => {
  holdOrders();

  sided("");
  const refused = seedOrder("no-sign-in");
  using((db) => holdOrder(db, refused, "owner"));
  const lead = () => withStandIn(() => leadRun(repo, { again: true }));
  await lead();
  assert.deepEqual(seen(), []);

  sided();
  await lead();
  const [run] = seen();
  assert.equal(realpathSync(run!.link), join(one, "auth.json"));

  const woken = seedOrder("woken");
  await withStandIn(() => wakeRun(woken));
  assert.equal(seen()[0]!.link, join(one, "auth.json"));

  sided("");
  const blocked = seedOrder("blocked");
  await withStandIn(() => wakeRun(blocked));
  assert.deepEqual(seen(), []);
  const { state, reason } = using((db) => orderById(db, blocked));
  assert.equal(state, "blocked");
  assert.match(reason!, /account "personal".*piSignInDir/);
});

test("on a work side a curator's run, a lead run and a wake use the gateway, each with its own model", { timeout: TEST_LIMIT_MS }, async () => {
  holdOrders();
  const file = (name: string) => join(repo, `.factory/workers/${name}/worker.md`);
  const names = ["curator", "lead", "foreman"];
  const before = names.map((name) => readFileSync(file(name), "utf8"));
  names.forEach((name, i) => writeFileSync(file(name), before[i]!.replace(/^  model: .*$/m, `  model: anthropic/example-${name}`)));
  const dir = gatewayDir("wired");
  atWork(dir);
  try {
    const request = using((db) => createRequest(db, { repo, text: "a request" }));
    const waiting = seedOrder("work-waiting");
    using((db) => holdOrder(db, waiting, "owner"));
    const runs: [name: string, run: () => Promise<void>][] = [
      ["curator", () => curateRun(request)],
      ["lead", () => leadRun(repo, { again: true })],
      ["foreman", () => wakeRun(seedOrder("work-woken"))],
    ];
    for (const [name, run] of runs) {
      await withStandIn(run);
      const [first] = seen();
      assert.ok(first, name);
      assert.equal(first.args[first.args.indexOf("--model") + 1], `anthropic/example-${name}`);
      assert.deepEqual(first.links, { "models.json": join(dir, "models.json"), "settings.json": join(dir, "settings.json") }, name);
      assert.deepEqual(first.anthropic, { ANTHROPIC_AUTH_TOKEN: "sesame" }, name);
    }
  } finally {
    names.forEach((name, i) => writeFileSync(file(name), before[i]!));
  }
});
