// A stand-in `codex` for the real adapter and wrapper: it answers `--version` and `hooks/list`, and plays one `exec`.
// Import `./env.ts` first.
import { CHURN_CONFIG_DIR, CHURN_STATE_DIR, cli, json, repo, root, until } from "./env.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { HcDriver } from "@churn/contracts";
import { statePaths } from "@churn/journal";
import { claimAttempt, openDb } from "../src/db.ts";
import { type Factory, launchAttempt, loadFactory } from "../src/start.ts";

export const codexHome = join(root, "codex-home");
const fakeBin = join(root, "fake-codex");
/** A file beside the fake, which tells it what to do or records what it was asked. */
export const fake = (name: string) => join(fakeBin, name);

const script = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const at = (name) => path.join(${JSON.stringify(fakeBin)}, name);
const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
const told = (name, otherwise) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), "utf8") : otherwise);
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  process.stdout.write(told("version", "codex-cli 0.0.0-fake\\n"));
} else if (argv[0] === "app-server") {
  appServer();
} else {
  exec();
}

/** Hashes the hook as Codex does, and trusts it by what \`hooks.state\` says. */
function appServer() {
  fs.appendFileSync(at("probes.jsonl"), JSON.stringify({ argv, codexHome: process.env.CODEX_HOME }) + "\\n");
  const mode = told("mode", "trusted");
  if (mode === "exit") return;
  if (mode === "silent") return setInterval(() => {}, 1000);
  const value = (key) => argv.find((arg) => arg.startsWith(key + "=")).slice(key.length + 1);
  const command = JSON.parse(/command=("(?:[^"\\\\]|\\\\.)*")/.exec(value("hooks.PreToolUse"))[1]);
  const identity = JSON.stringify({
    event_name: "pre_tool_use",
    hooks: [{ async: false, command, onFailure: "block", timeout: 600, type: "command" }],
    matcher: "*",
  });
  const hash = "sha256:" + crypto.createHash("sha256").update(identity).digest("hex");
  const trusted = value("hooks.state").includes(hash);
  const ours = {
    source: "sessionFlags",
    key: "/<session-flags>/config.toml:pre_tool_use:0:0",
    currentHash: mode === "modified" ? "sha256:other" : hash,
    trustStatus: mode === "untrusted" || mode === "modified" ? mode : trusted ? "trusted" : "untrusted",
    enabled: true,
  };
  const hooks = [{ source: "user", key: "other", trustStatus: "untrusted" }, ...(mode === "missing" ? [] : [ours])];
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    while (mode === "held" && !fs.existsSync(at("release"))) wait();
    const { id, method } = JSON.parse(line);
    if (mode === "garbled") return console.log("not JSON");
    if (mode === "error") return console.log(JSON.stringify({ id, error: { message: "no" } }));
    if (method === "initialize") console.log(JSON.stringify({ id, result: {} }));
    if (method === "hooks/list") console.log(JSON.stringify({ id, result: { data: [{ hooks }] } }));
  });
}

/** Starts the declared server as Codex does, with only \`HOME\` and \`PATH\`, and calls its tools. */
async function useTools(calls) {
  const setting = (key) => {
    const arg = argv.find((each) => each.startsWith("mcp_servers.churn." + key + "="));
    return JSON.parse(arg.slice(arg.indexOf("=") + 1));
  };
  const args = setting("args");
  const env = { HOME: process.env.HOME, PATH: process.env.PATH };
  const server = require("node:child_process").spawn(setting("command"), args, { env, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  require("node:readline").createInterface({ input: server.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)(message.error ?? message.result);
  });
  let next = 0;
  const ask = (method, params) =>
    new Promise((resolve) => {
      waiting.set(next, resolve);
      server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: next++, method, params }) + "\\n");
    });
  const results = {
    environment: Object.keys(process.env),
    handedOver: fs.existsSync(path.join(args[2], "codex-check-env.json")),
    discover: await ask("server/discover", {}),
    initialize: await ask("initialize", { protocolVersion: "2025-06-18" }),
    tools: (await ask("tools/list", {})).tools.map((tool) => tool.name),
    calls: [],
  };
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
  for (const [name, input] of calls) results.calls.push(await ask("tools/call", { name, arguments: input }));
  server.stdin.end();
  fs.writeFileSync(at("results.json"), JSON.stringify(results));
}

function exec() {
  fs.writeFileSync(at("argv.json"), JSON.stringify(["codex", ...argv]));
  // What was in its folder when it started.
  fs.writeFileSync(at("files.json"), JSON.stringify(fs.readdirSync(".")));
  let input = "";
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", async () => {
    fs.writeFileSync(at("stdin"), input);
    const two = (n) => String(n).padStart(2, "0");
    const session = (ms, tokens, cwd, rate_limits) => {
      const hex = ms.toString(16).padStart(12, "0");
      const id = hex.slice(0, 8) + "-" + hex.slice(8) + "-7000-8000-" + crypto.randomBytes(6).toString("hex");
      const time = new Date(Math.floor(ms / 1000) * 1000);
      const day = [String(time.getFullYear()), two(time.getMonth() + 1), two(time.getDate())];
      const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map(two).join("-");
      const file = path.join(process.env.CODEX_HOME, "sessions", ...day, "rollout-" + day.join("-") + "T" + clock + "-" + id + ".jsonl");
      const total = { input_tokens: tokens, cached_input_tokens: 40, cache_write_input_tokens: 0, output_tokens: 7 };
      // The file \`ending\` says how the turn ends, when not with a report.
      const ending = JSON.parse(told("ending", "null")) ?? { last_agent_message: "Done.\\nOUTCOME: done" };
      if (ending.error) process.exitCode = 1;
      const records = [
        { type: "session_meta", payload: { id, cwd } },
        { type: "token_usage_record", payload: { response_id: "r", model: "gpt-stub" } },
        {
          type: "event_msg",
          timestamp: new Date(now - 1000).toISOString(),
          payload: { type: "token_count", info: { total_token_usage: total }, rate_limits },
        },
        { type: "event_msg", payload: { type: "task_complete", ...ending } },
      ];
      const write = () => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, records.map((record) => JSON.stringify(record) + "\\n").join(""));
      };
      return { id, file, write };
    };
    const now = Date.now();
    // Its own session records what the file \`rate_limits\` holds, and the decoys a window that is full.
    const own = session(now, 100, process.cwd(), JSON.parse(told("rate_limits", "null")));
    const full = { primary: { used_percent: 99, window_minutes: 300, resets_at: Math.floor(now / 1000) + 3600 } };
    session(now + 5000, 900, "/elsewhere", full).write();
    session(now - 5000, 800, process.cwd(), full).write();
    fs.writeFileSync(at("session.json"), JSON.stringify({ id: own.id, file: own.file }));
    console.log(JSON.stringify({ type: "thread.started", thread_id: own.id }));
    if (fs.existsSync(at("calls.json"))) await useTools(JSON.parse(told("calls.json")));
    while (!fs.existsSync(at("go"))) wait();
    if (fs.existsSync(at("write.json"))) {
      const { file, content } = JSON.parse(told("write.json"));
      fs.writeFileSync(file, content);
    }
    own.write();
    console.log(JSON.stringify({ type: "turn.started" }));
    // The session is written, and the agent goes on while the file \`hold\` is there.
    while (fs.existsSync(at("hold"))) wait();
  });
}
`;

/** Writes the fake, its home, and a user config whose account uses that home. */
export function installFakeCodex(): void {
  mkdirSync(codexHome);
  mkdirSync(fakeBin);
  writeFileSync(fake("codex"), script, { mode: 0o755 });
  writeFileSync(
    join(CHURN_CONFIG_DIR!, "config.yaml"),
    `accounts:\n  personal: { env: { CODEX_HOME: ${codexHome} } }\n  work: {}\n`,
  );
}

/** Records a fresh reading: earlier cases leave tasks running, and without a reading only one may run. */
export function openCodexAllowance(): void {
  const now = Date.now();
  const row = {
    window: "primary", usedPercent: 10, windowMinutes: 300,
    resetsAt: new Date(now + 3 * 3_600_000).toISOString(), observedAt: new Date(now).toISOString(),
  };
  mkdirSync(CHURN_STATE_DIR!, { recursive: true });
  writeFileSync(join(CHURN_STATE_DIR!, "codex-meter.json"), JSON.stringify({ version: 1, codex: { personal: [row] } }));
}

/** What each probe of the hook was run with. */
export function probes(): { argv: string[]; codexHome: string }[] {
  if (!existsSync(fake("probes.jsonl"))) return [];
  return readFileSync(fake("probes.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

/** Launches a Codex role with the real adapter, and hands its terminal to nothing. */
export async function codexLaunch(
  role: string,
  slug: string,
  { checks = [], change }: { checks?: string[]; change?: (factory: Factory) => void } = {},
) {
  const paths = statePaths(process.env, "t");
  mkdirSync(dirname(paths.db), { recursive: true });
  const db = openDb(paths.db);
  try {
    const factory = await loadFactory(repo);
    change?.(factory);
    const claim = claimAttempt(db, {
      factory: "t", repo, slug, title: slug, goal: "g", definitionHash: factory.hash, role,
      checks, minutes: 60, lastRunDir: 0, runDir: paths.attempt,
    });
    assert.ok("attemptId" in claim);
    const { attemptId: id, runDir, startedAt } = claim;
    const hc = { run: async () => ({ address: "t1" }), list: async () => [] } as unknown as HcDriver;
    await launchAttempt({ db, hc, paths, factory }, {
      id, order: slug, role, repo, title: slug, brief: "b", checks, runDir, startedAt,
    });
    return { id, runDir };
  } finally {
    db.close();
  }
}

/** Runs `churn attempt` with its own stdin held open, and the fake first on its `PATH`. */
export function codexWrapper(t: TestContext, runDir: string) {
  for (const name of ["argv.json", "stdin", "session.json", "go"]) rmSync(fake(name), { force: true });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${fakeBin}${delimiter}${process.env.PATH}` };
  delete env.HC_TERMINAL_ID;
  const cwd = json(runDir, "attempt.json").worktree;
  const child = spawn(process.execPath, [cli, "attempt", runDir], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => void child.kill("SIGKILL"));
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  return { child, closed: once(child, "close"), stdout: () => stdout, stderr: () => stderr };
}

/** Waits for the agent to announce its session, and fails with the reason of a wrapper that ended without it. */
export async function announcement(wrapper: ReturnType<typeof codexWrapper>) {
  let ended = false;
  void wrapper.closed.then(() => (ended = true));
  await until(() => ended || wrapper.stdout().includes("thread.started"), "the announcement, or the wrapper's end");
  assert.ok(wrapper.stdout().includes("thread.started"), `no announcement: ${wrapper.stderr()}`);
}
