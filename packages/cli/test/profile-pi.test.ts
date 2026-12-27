// pi runs on the sign-in of the factory's account. A stand-in pi takes the place of the model.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, churn, HOME, makeRepo, repo, root, TEST_LIMIT_MS } from "./env.ts";
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Role } from "@churn/contracts";
import { loadUserConfig } from "@churn/definition";
import { statePaths } from "@churn/journal";
import { curateRun } from "../src/curate.ts";
import { runCurator } from "../src/curator-pi.ts";
import {
  createOrder, createRequest, type Db, finishRequest, holdOrder, once, openDb, orderById,
} from "../src/db.ts";
import type { ForemanContext } from "../src/foreman.ts";
import { runLead } from "../src/lead-pi.ts";
import { leadRun } from "../src/lead-run.ts";
import { agentDir, piSignIn, runPi } from "../src/pi.ts";
import { wakeRun } from "../src/wake.ts";
import { foremanFactory } from "./foreman-factory.ts";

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
const seen = { args, dir, link: readlinkSync(dir + "/auth.json"), names: readdirSync(dir) };
appendFileSync(__dirname + "/seen.jsonl", JSON.stringify(seen) + "\\n");
const message = { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" };
console.log(JSON.stringify({ type: "message_end", message }));
`, { mode: 0o700 });

const seenFile = join(bin, "seen.jsonl");
/** What the stand-in saw since the last call. */
function seen(): { args: string[]; dir: string; link: string; names: string[] }[] {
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

const sided = (personal = one, work = two) =>
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `side: personal\nfactories: [{ path: ${repo} }]\ntrees: [{ path: ${root}, accounts: [personal] }]\n` +
      `accounts:\n  personal: ${personal ? `{ piSignInDir: ${personal} }` : "{}"}\n  work: { piSignInDir: ${work} }\n`,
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

  for (const dir of [join(root, "missing"), signInDir("empty", ""), ""]) {
    sided(dir);
    for (const args of [
      ["order", "--title", "a title", "--goal-file", file],
      ["say", order, "--text-file", file, "--key", "k"],
      ["curate", "new", "--text-file", file],
      ["curate", "answer", request, "--text-file", file],
      ["curate", "hand-in", request],
    ]) {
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

test("a wake and a lead run use the account's sign-in",{ timeout: TEST_LIMIT_MS }, async () => {
  // Every other order is held, so that nothing else wakes a foreman.
  using((db) => {
    for (const { order_id } of db.prepare("SELECT order_id FROM orders WHERE repo = ?").all(repo)) {
      holdOrder(db, order_id as string, "owner");
    }
  });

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
