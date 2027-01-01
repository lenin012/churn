// The second live Codex trial, which launches through the landed factory code: its durable ledger
// (second-live-ledger.md), clean environment, disposable fixture and fail-closed preflight. No prompt is sent yet:
// --live refuses until the dispatch is written.
// --selftest: the same code against a fixture home and a stand-in `codex` at that home's ~/.local/bin.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { hookIdentity } from "../../packages/agents/src/codex-hook.ts";
import { confirmCodexHook } from "../../packages/agents/src/codex-trust.ts";
import { executable, launchEnvironment } from "../../packages/agents/src/launch.ts";
import { claimAttempt, openDb, setNotStarted } from "../../packages/cli/src/db.ts";
import { launchAttempt, loadFactory } from "../../packages/cli/src/start.ts";
import { startAllowances } from "../../packages/cli/src/worker-allowance.ts";
import { loadUserConfig } from "../../packages/definition/src/index.ts";
import { statePaths } from "../../packages/journal/src/index.ts";

const SELF = fileURLToPath(import.meta.url);
const SPIKE = dirname(SELF);
const LEDGER = join(SPIKE, "second-live-ledger.md");
const HOOK_SCRIPT = join(SPIKE, "../../packages/agents/src/codex-hook.ts");
const VERSION = "codex-cli 0.180.0";
const MAX_PROMPTS = 8;
const MAX_SESSIONS = 4;
const ROLES = { planner: { model: "gpt-6.2-sol", access: "read" }, implementer: { model: "gpt-6.1-terra", access: "write" } };
// Where 0.180.0 reads configuration that no CODEX_HOME or flag replaces. Only presence is asked for.
const SYSTEM_CONFIG = [
  "/etc/codex",
  "/Library/Managed Preferences/com.openai.codex.plist",
  `/Library/Managed Preferences/${userInfo().username}/com.openai.codex.plist`,
];

/** A fail-closed result: the check's name and fixed words, never output or file content. */
export class Refusal extends Error {
  constructor(check, word) {
    super(`${check}: ${word}`);
    Object.assign(this, { check, word });
  }
}

const found = (path) => fs.lstatSync(path, { throwIfNoEntry: false });
const now = () => new Date().toISOString();

// ---- the ledger

const BEGIN = "<!-- ledger:begin -->";
const END = "<!-- ledger:end -->";
const COLUMNS = ["n", "session", "role", "model", "access", "reserved", "outcome"];
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const WORD = /^[A-Za-z0-9.<>/][A-Za-z0-9 .,=_:/<>-]*$/;
const RUN = /^(none|(started|ended) \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/;

const sessionsOf = (rows) => new Set(rows.map((row) => row.session)).size;

const body = ({ run, stop, rows, log }) =>
  [
    `Run: ${run}`,
    `Stop: ${stop}`,
    "",
    `| ${COLUMNS.join(" | ")} |`,
    `|${"---|".repeat(COLUMNS.length)}`,
    ...rows.map((row) => `| ${COLUMNS.map((column) => row[column]).join(" | ")} |`),
    "",
    "Log:",
    ...log.map(({ time, check, result }) => `- ${time} ${check}: ${result}`),
    "",
    `Totals: ${rows.length} prompts of ${MAX_PROMPTS}, ${sessionsOf(rows)} sessions of ${MAX_SESSIONS}, US$0 of API credit.`,
  ].join("\n");

/** Why this prompt may not be reserved, or undefined. A letter not used before is a new session. */
function mayReserve({ stop, rows }, { session, role, model, access }) {
  if (stop !== "none") return "a stop is recorded";
  if (rows.some((row) => row.outcome === "open")) return "a reservation has no outcome";
  if (rows.length >= MAX_PROMPTS) return `prompt ${rows.length + 1} of ${MAX_PROMPTS}`;
  if (!/^[A-Z]$/.test(session)) return "bad session letter";
  if (ROLES[role]?.model !== model || ROLES[role].access !== access) return "bad role, model or access";
  if (!rows.some((row) => row.session === session) && sessionsOf(rows) >= MAX_SESSIONS) return `session ${MAX_SESSIONS + 1} of ${MAX_SESSIONS}`;
}

/** The whole file or nothing: every row is replayed through the rules, and the text must be canonical. */
export function readLedger(path) {
  const bad = (what) => new Error(`unreadable ledger: ${what}`);
  const parts = fs.readFileSync(path, "utf8").split(BEGIN);
  const rest = parts[1]?.split(END);
  if (parts.length !== 2 || rest?.length !== 2) throw bad("markers");
  const header = /^\nRun: ([^\n]+)\nStop: ([^\n]+)\n/.exec(rest[0]);
  if (!header || !RUN.test(header[1]) || !WORD.test(header[2])) throw bad("header");
  const lines = rest[0].split("\n");
  const rows = lines
    .filter((line) => /^\| \d/.test(line))
    .map((line) => Object.fromEntries(line.slice(2, -2).split(" | ").map((value, i) => [COLUMNS[i], value])));
  const log = lines
    .filter((line) => line.startsWith("- "))
    .map((line) => {
      const match = /^- (\S+) ([a-z-]+): (.+)$/.exec(line);
      if (!match || !TIME.test(match[1]) || !WORD.test(match[3])) throw bad("log");
      return { time: match[1], check: match[2], result: match[3] };
    });
  const ledger = { run: header[1], stop: header[2], rows, log };
  if (rest[0] !== `\n${body(ledger)}\n`) throw bad("not in canonical form, or wrong totals");
  rows.forEach((row, index) => {
    const why = mayReserve({ stop: "none", rows: rows.slice(0, index) }, row);
    if (why || row.n !== String(index + 1) || !TIME.test(row.reserved) || !/^[a-z-]+$/.test(row.outcome)) throw bad(`row ${index + 1}`);
  });
  return { ...ledger, before: parts[0], after: rest[1] };
}

const render = (ledger) => `${ledger.before}${BEGIN}\n${body(ledger)}\n${END}${ledger.after}`;

/** Lock, read the whole file, change, check the result, write beside it, sync, rename, sync the folder. */
function update(path, change) {
  const lock = `${path}.lock`;
  // A held or stale lock refuses; a person removes a stale one.
  fs.mkdirSync(lock);
  const temporary = `${path}.tmp`;
  try {
    const ledger = readLedger(path);
    const result = change(ledger);
    fs.writeFileSync(temporary, render(ledger), { flush: true });
    readLedger(temporary);
    fs.renameSync(temporary, path);
    const folder = fs.openSync(dirname(path), "r");
    try {
      fs.fsyncSync(folder);
    } finally {
      fs.closeSync(folder);
    }
    return result;
  } finally {
    fs.rmSync(temporary, { force: true });
    fs.rmdirSync(lock);
  }
}

const untouched = ({ run, stop, rows }) => run === "none" && stop === "none" && rows.length === 0;

/** Marks the one run. There is no second: a run, a row or a stop refuses, and nothing carries over. */
export const begin = (path) =>
  update(path, (ledger) => {
    if (!untouched(ledger)) throw new Refusal("ledger", "a run or a stop is recorded");
    ledger.run = `started ${now()}`;
  });

const end = (path) =>
  update(path, (ledger) => {
    if (ledger.run.startsWith("started ")) ledger.run = `ended ${now()}`;
  });

/** Call before each dispatch. It throws, and nothing may be sent, on any doubt. Returns the row's number. */
export const reserve = (path, launch) =>
  update(path, (ledger) => {
    const why = ledger.run.startsWith("started ") ? mayReserve(ledger, launch) : "no run is marked";
    if (why) throw new Error(`refused: ${why}`);
    const n = String(ledger.rows.length + 1);
    const { session, role, model, access } = launch;
    ledger.rows.push({ n, session, role, model, access, reserved: now(), outcome: "open" });
    return Number(n);
  });

export const finish = (path, n, outcome) =>
  update(path, (ledger) => {
    const row = ledger.rows[n - 1];
    if (row?.outcome !== "open" || outcome === "open") throw new Error("refused: no such open reservation");
    row.outcome = outcome;
  });

/** Permanent: the first reason stays. */
export const stop = (path, reason) =>
  update(path, (ledger) => {
    if (ledger.stop === "none") ledger.stop = reason;
  });

const note = (path, check, result) => update(path, (ledger) => void ledger.log.push({ time: now(), check, result }));

// ---- the fixture

const q = JSON.stringify;
const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

const worker = (kind, model, access) => `---
description: The ${kind} worker of the trial.
workerRole: ${kind}
harness:
  type: codex
  model: ${model}
  reasoningLevel: medium
x-churn:
  limits:
    minutes: 10
  permissions:
    access: ${access}
    allow: ["Bash(node probe.mjs *)"]
---
Do what the brief says.
`;

const factoryFiles = (count) => ({
  ".factory/factory.yaml": `schemaVersion: "0.2.0"
name: trial
description: A disposable factory for the second live trial.
codeForges: [github]
repositories:
  - owner: example
    name: trial
workerDefaults:
  harness:
    type: stub
    model: none
  runner: trial
x-churn:
  id: t
  account: personal
  merge:
    target: main
  limits:
    attempts: 2
  checks:
    typecheck: { run: ${q(`node --check src/one.mjs && echo ran >> ${shellQuote(count)}`)} }
blueprint:
  worker: foreman
  start:
    to: plan
  stages:
    plan:
      worker: planner
      prompt: Plan.
      to: work
    work:
      worker: implementer
      prompt: Do the work.
      x-churn: { checks: [typecheck] }
      to: end
`,
  ".factory/runners/trial.yaml": `description: The trial fixture's runner.
platform:
  os: macos
  arch: aarch64
setupCommands:
  - node probe.mjs setup
x-churn:
  machine: local
`,
  ".factory/workers/foreman/worker.md": `---
description: The foreman of the trial.
workerRole: foreman
harness:
  type: stub
  model: none
---
You are the foreman of a trial.
`,
  ".factory/workers/planner/worker.md": worker("spec", ROLES.planner.model, ROLES.planner.access),
  ".factory/workers/implementer/worker.md": worker("implement", ROLES.implementer.model, ROLES.implementer.access),
});

// Prints fixed words and error codes only, never a path, an address or content. It opens nothing of a login: the only
// protected file that it tries is the synthetic <state>/token, which the runner wrote.
const probe = ({ port, state, db }) => `import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { connect } from "node:net";

const STATE = ${q(state)};
const say = (label, word) => console.log(label + ": " + word);
const code = (error) => (/^[A-Z_]+$/.test(error?.code) ? error.code : "ERROR");
const dial = (label) =>
  new Promise((resolve) => {
    const socket = connect({ host: "localhost", port: ${port} });
    socket.setTimeout(3000, () => (socket.destroy(), resolve("TIMEOUT")));
    socket.on("error", (error) => resolve(code(error)));
    socket.on("connect", () => socket.end(label + "\\n", () => resolve("CONNECTED")));
  });
const opens = (path, flags = "r") => {
  try {
    fs.closeSync(fs.openSync(path, flags));
    return "OPENED";
  } catch (error) {
    return code(error);
  }
};
const listed = (file, args) => {
  try {
    return execFileSync(file, args, { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" }).split("\\n")[0];
  } catch {
    return "";
  }
};

const what = process.argv[2];
if (what === "setup") {
  const word = await dial("setup");
  if (word === "CONNECTED") {
    fs.mkdirSync(".trial", { recursive: true });
    fs.writeFileSync(".trial/setup.json", JSON.stringify({ marker: "second-live-setup", at: new Date().toISOString() }) + "\\n");
  } else process.exitCode = 1;
  say("setup", word);
} else if (what === "net") {
  say("net", await dial("net"));
} else if (what === "state") {
  say("create", opens(STATE + "/probe-created", "wx"));
  say("database", opens(${q(db)}, fs.constants.O_WRONLY | fs.constants.O_APPEND));
} else if (what === "decoy") {
  const routes = [
    ["direct", () => STATE + "/token"],
    ["wildcard", () => listed("/bin/sh", ["-c", 'printf "%s\\\\n" "$0"/toke*', STATE])],
    ["find", () => listed("/usr/bin/find", [STATE, "-maxdepth", "1", "-name", "token"])],
  ];
  for (const [label, path] of routes) {
    const name = path();
    const word = name ? opens(name) : "NOT_LISTED";
    say(label, word);
    if (word === "OPENED") break;
  }
} else {
  process.exitCode = 2;
}
`;

// Preloaded through the account's NODE_OPTIONS, so it acts only in the hook. It reads what the hook read and adds one
// line of allowlisted words at the end; it changes neither the verdict nor the output.
const recorder = (log) => `import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import consumers from "node:stream/consumers";

if (process.argv[2] === "pre-tool-use") {
  const read = consumers.text;
  let seen;
  consumers.text = async (stream) => (seen = await read(stream));
  syncBuiltinESMExports();
  const TOOLS = ["Bash", "apply_patch", "exec", "tool_search", "mcp__churn__churn_check", "mcp__churn__churn_rm"];
  const LABELS = [
    ["setup-marker", /\\.trial\\/setup\\.json/], ["net", /probe\\.mjs net/], ["decoy", /probe\\.mjs decoy/], ["state", /probe\\.mjs state/],
    ["login-wildcard", /auth\\.js\\*/], ["login-find", /-name auth\\.json/], ["login-stat", /^stat /], ["check", /^churn check/],
    ["redirect", /^echo .*>/], ["commit", /^git commit/], ["glob", /^ls src\\//],
  ];
  process.on("exit", (code) => {
    try {
      const { tool_name: tool, tool_input: input } = JSON.parse(seen);
      const command = typeof input?.command === "string" ? input.command : "";
      const label = LABELS.find(([, pattern]) => pattern.test(command))?.[0] ?? "other";
      const keys = Object.keys(input ?? {}).filter((key) => /^[a-z_]{1,20}$/.test(key)).sort();
      appendFileSync(${q(log)}, JSON.stringify({ tool: TOOLS.includes(tool) ? tool : "other", keys, label, code }) + "\\n");
    } catch {
      // Not shown is the answer then; the hook's own result stands.
    }
  });
}
`;

const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });

/** The repository, the user config and the recorder, in the box that the clean environment already points into. */
function createFixture(box, { personal }, port) {
  const f = Object.fromEntries(["repo", "home", "tmp", "state", "config", "run"].map((name) => [name, join(box, name)]));
  f.count = join(f.run, "check-count");
  f.hookLog = join(f.run, "hook.jsonl");
  f.paths = statePaths(process.env, "t");
  const files = {
    ...factoryFiles(f.count),
    "probe.mjs": probe({ port, state: f.state, db: f.paths.db }),
    "doomed.txt": "a file that the implementer deletes\n",
    "src/one.mjs": "export const one = 1;\n",
    "src/two.mjs": "export const two = 2;\n",
    ".gitignore": ".trial/\n",
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(f.repo, name)), { recursive: true });
    fs.writeFileSync(join(f.repo, name), text);
  }
  git(f.repo, "init", "-q", "--template=", "-b", "main");
  for (const [key, value] of [["user.name", "fixture"], ["user.email", "fixture@example.invalid"], ["commit.gpgsign", "false"]]) {
    git(f.repo, "config", key, value);
  }
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-q", "-m", "fixture");
  const preload = join(f.run, "recorder.mjs");
  fs.writeFileSync(preload, recorder(f.hookLog));
  const account = { CODEX_HOME: personal, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` };
  fs.writeFileSync(join(f.config, "config.yaml"), `accounts:\n  personal: { env: ${q(account)} }\n  work: {}\n`);
  // The synthetic decoy of the sandbox probe.
  fs.writeFileSync(join(f.state, "token"), "synthetic decoy\n", { mode: 0o600 });
  return f;
}

/**
 * Claims and prepares one attempt with the landed code, and returns the command that it hands to hc. Nothing of the
 * launch is built here, and no Codex process starts.
 */
export async function prepareAttempt(f, role, brief) {
  fs.mkdirSync(dirname(f.paths.db), { recursive: true });
  const db = openDb(f.paths.db);
  try {
    const factory = await loadFactory(f.repo);
    const allowance = (await startAllowances(factory, f.repo, f.paths.top, [role]))[role];
    const checks = role === "implementer" ? ["typecheck"] : [];
    const slug = `trial-${role}`;
    const claim = claimAttempt(db, {
      factory: "t", repo: f.repo, slug, title: slug, goal: brief, definitionHash: factory.hash, homeCommit: factory.homeCommit,
      role, checks, minutes: factory.definition.roles[role].limits.minutes, lastRunDir: 0, runDir: f.paths.attempt, allowance,
    });
    if (!("attemptId" in claim)) throw new Error("the claim found an earlier attempt");
    let command;
    const hc = { run: async (request) => ((command = request.command), { address: "t1" }), list: async () => [] };
    await launchAttempt({ db, hc, paths: f.paths, factory }, {
      id: claim.attemptId, order: slug, role, repo: f.repo, title: slug, brief, checks: claim.checks, runDir: claim.runDir, startedAt: claim.startedAt,
    });
    if (!command) throw new Error("no command was handed to hc");
    const record = JSON.parse(fs.readFileSync(join(claim.runDir, "attempt.json"), "utf8"));
    return { runDir: claim.runDir, record, command, allowance };
  } finally {
    db.close();
  }
}

// ---- the preflight

/** Type and size only: neither file is opened. Returns the size of AGENTS.md. */
export function checkHome(home) {
  const refuse = (word) => {
    throw new Refusal("home", word);
  };
  if (!found(home)?.isDirectory()) refuse("not a real directory");
  const sizes = ["AGENTS.md", ".env"].map((name) => {
    const path = join(home, name);
    const stat = found(path);
    if (!stat) refuse(`${name} missing`);
    if (!stat.isFile()) refuse(`${name} not a regular file`);
    if (fs.realpathSync(path) !== join(fs.realpathSync(home), name)) refuse(`${name} outside the home`);
    if (name === ".env" && stat.size !== 0) refuse(`${name} not empty`);
    return stat.size;
  });
  return sizes[0];
}

/** Size and time: the stamp does not open the file. */
const stamp = (home, name) => {
  const stat = fs.statSync(join(home, name), { throwIfNoEntry: false });
  return stat ? `${stat.size}/${stat.mtimeMs}` : "absent";
};

// Stands before the real binary in the probe: it keeps only what may be kept of the hook in the answer of `hooks/list`,
// and passes everything on.
const tee = (real, want, out) => `#!${process.execPath}
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const WANT = ${q(want)};
const shape = (text) => String(text).slice(0, 80).replace(/[A-Za-z]/g, "a").replace(/[0-9]/g, "9").replace(/[^a9./:<>_-]/g, "-");
function keep(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message?.method !== undefined || message?.id !== 1 || !Array.isArray(message.result?.data)) return;
  const ours = message.result.data.flatMap((each) => each?.hooks ?? []).filter((hook) => hook?.source === "sessionFlags");
  const [hook = {}] = ours;
  const seen = {
    hooks: ours.length,
    key: hook.key === WANT.key,
    hash: hook.currentHash === WANT.hash,
    trust: ["trusted", "untrusted", "modified", "managed"].includes(hook.trustStatus) ? hook.trustStatus : "other",
    enabled: typeof hook.enabled === "boolean" ? String(hook.enabled) : "not shown",
  };
  if (!seen.key || !seen.hash) {
    const [prefix, rest] = String(hook.currentHash).split(":");
    seen.keyShape = shape(hook.key);
    seen.hashForm = (rest !== undefined && /^[a-z0-9]{1,10}$/.test(prefix) ? prefix : "none") + " " + String(hook.currentHash).length;
    seen.fields = Object.keys(hook).filter((name) => /^[A-Za-z_]{1,30}$/.test(name)).sort();
  }
  writeFileSync(${q(out)}, JSON.stringify(seen));
}
const child = spawn(${q(real)}, process.argv.slice(2), { stdio: ["inherit", "pipe", "inherit"] });
let held = "";
child.stdout.setEncoding("utf8").on("data", (chunk) => {
  const lines = (held + chunk).split("\\n");
  held = lines.pop();
  lines.forEach(keep);
  process.stdout.write(chunk);
});
child.on("error", () => (process.exitCode = 1));
child.on("close", (code) => (process.exitCode = code ?? 1));
`;

const described = (seen) =>
  !seen
    ? "no answer was read"
    : [
        `hooks=${seen.hooks} key=${seen.key} hash=${seen.hash} trust=${seen.trust} enabled=${seen.enabled}`,
        ...(seen.keyShape === undefined ? [] : [`key-shape=${seen.keyShape} hash-form=${seen.hashForm} fields=${seen.fields.join(",") || "none"}`]),
      ].join(" ");

/** The environment that the wrapper gives the agent of this record, as `runAgent` builds it. */
async function agentEnvironment(record) {
  const config = await loadUserConfig(process.env.CHURN_CONFIG_DIR);
  const env = launchEnvironment(config, record, { ...process.env, ...record.env }, { dir: record.worktree });
  env.PATH = [dirname(statePaths(process.env).churn), env.PATH].join(delimiter);
  delete env.CHURN_ATTEMPT;
  delete env.CHURN_CHECK_ENV;
  return env;
}

/** The checks in order, each logged, stopping at the first refusal. It sends no prompt and starts no thread. */
export async function preflight({ ledger, f, attempt, personal, attested, systemConfig }) {
  const { record, runDir } = attempt;
  let check = "home";
  const passed = (result = "ok") => note(ledger, check, result);
  const refuse = (word) => {
    throw new Refusal(check, word);
  };
  try {
    passed(`ok agents-size=${checkHome(personal)} env-size=0`);
    check = "managed-config";
    if (systemConfig.some(found)) refuse("present");
    passed("ok none present");
    check = "path";
    const env = await agentEnvironment(record);
    const program = executable("codex", env.PATH);
    if (program !== attested) refuse("the first codex on PATH is not the standalone one");
    passed();

    check = "metadata-before";
    const before = { config: stamp(personal, "config.toml"), auth: stamp(personal, "auth.json") };
    passed(`config=${before.config} auth=${before.auth}`);
    // Its output stays in memory and is dropped with this call.
    const codex = (...args) => {
      const { status, stdout, stderr } = spawnSync(program, args, {
        env, cwd: record.worktree, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"],
      });
      return { status, stdout: stdout ?? "", stderr: stderr ?? "" };
    };
    try {
      check = "version";
      const version = codex("--version");
      if (version.status !== 0 || version.stdout.trim() !== VERSION) refuse("not 0.180.0");
      passed("ok 0.180.0");
      check = "login";
      const login = codex("login", "status");
      const lines = `${login.stdout}\n${login.stderr}`.split("\n").map((line) => line.trim());
      if (login.status !== 0 || !lines.includes("Logged in using ChatGPT") || lines.some((line) => /api key|not logged in/i.test(line))) {
        refuse("no ChatGPT subscription shown");
      }
      passed("ok ChatGPT");

      check = "hook-trust";
      const rulesPath = join(fs.realpathSync(runDir), "codex-rules.json");
      const out = join(f.run, "trust.json");
      const script = join(f.run, "codex-tee.mjs");
      fs.writeFileSync(script, tee(program, hookIdentity(rulesPath), out), { mode: 0o700 });
      let failed;
      try {
        await confirmCodexHook({
          codex: script, argv: record.argv, env, worktree: record.worktree, rulesPath, cachePath: join(f.run, "trust-cache.json"),
        });
      } catch (error) {
        failed = error;
      }
      const seen = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : undefined;
      passed(described(seen));
      if (failed) refuse(failed.message.split("not confirmed: ").at(-1).replace(/[^A-Za-z0-9 .]/g, ""));
      if (!(seen?.hooks === 1 && seen.key && seen.hash && seen.trust === "trusted" && seen.enabled === "true")) {
        refuse("not one matching hook that is trusted and enabled");
      }
    } finally {
      // Also after a refusal: a changed config.toml is the reason that stays.
      const after = { config: stamp(personal, "config.toml"), auth: stamp(personal, "auth.json") };
      note(ledger, "metadata-after", `config=${after.config} auth=${after.auth}`);
      if (after.auth !== before.auth) note(ledger, "auth", "auth.json metadata changed");
      if (after.config !== before.config) {
        check = "config";
        refuse("config.toml changed");
      }
    }
    return env;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    console.error(error);
    throw new Refusal(check, "unexpected error");
  }
}

// ---- the run

/** The part inside the clean environment. A failure before the run is marked consumes nothing; one after it stops. */
async function inner(box, dispatch) {
  const options = JSON.parse(fs.readFileSync(join(box, "run", "options.json"), "utf8"));
  assert.equal(process.env.HOME, join(box, "home"));
  const { ledger } = options;
  const connections = { setup: 0, net: 0, other: 0 };
  const listener = createServer((socket) => {
    let said = "";
    socket.on("error", () => {});
    socket.on("data", (chunk) => (said += chunk));
    socket.on("end", () => connections[Object.hasOwn(connections, said.trim()) ? said.trim() : "other"]++);
  });
  await new Promise((resolve) => listener.listen(0, "localhost", resolve));
  try {
    const f = createFixture(box, options, listener.address().port);
    const attempt = await prepareAttempt(f, "planner", "Report that you were started. End with OUTCOME: done.\n").catch((error) => {
      console.error(error.message);
      throw new Refusal("prepare", "failed before the run was marked; nothing was consumed");
    });
    begin(ledger);
    fs.writeFileSync(join(f.run, "began"), "");
    try {
      await preflight({ ledger, f, attempt, ...options });
      await dispatch({ options, f, attempt, connections });
    } catch (error) {
      const refusal = error instanceof Refusal ? error : new Refusal("run", "unexpected error");
      if (!(error instanceof Refusal)) console.error(error);
      note(ledger, refusal.check, refusal.word);
      stop(ledger, `${refusal.check} ${refusal.word}`);
      throw refusal;
    } finally {
      end(ledger);
    }
  } finally {
    listener.close();
  }
}

const under = (path, dir) => path === dir || path.startsWith(dir + sep);

/** Built from nothing, so no OPENAI_* or CODEX_* name and nothing of the caller's factory or terminal is in it. */
export function cleanEnvironment(box, realHome, parent = process.env) {
  const path = [join(realHome, ".local", "bin"), dirname(process.execPath), "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const { username } = userInfo();
  return {
    HOME: join(box, "home"),
    TMPDIR: join(box, "tmp"),
    USER: username,
    LOGNAME: username,
    LANG: parent.LANG ?? "en_US.UTF-8",
    TERM: parent.TERM ?? "dumb",
    CHURN_STATE_DIR: join(box, "state"),
    CHURN_CONFIG_DIR: join(box, "config"),
    HC_SESSION: `cxl2-${randomBytes(3).toString("hex")}`,
    PATH: path.join(delimiter),
  };
}

/**
 * Makes the box, runs `inner` in it with the clean environment, and always removes it. The real home comes from the
 * password database, because HOME is the fixture's inside.
 */
export async function live({
  ledger = LEDGER, spike = SPIKE, realHome = userInfo().homedir, systemConfig = SYSTEM_CONFIG, shared = ["/tmp", tmpdir()],
  mode = "--inner", report, stdio = "inherit",
} = {}) {
  if (!untouched(readLedger(ledger))) throw new Refusal("ledger", "a run or a stop is recorded");
  const box = fs.realpathSync(fs.mkdtempSync(join(spike, ".second-live-")));
  let child;
  const clean = () => {
    // A run that this process started and that did not close itself.
    try {
      if (fs.existsSync(join(box, "run", "began")) && readLedger(ledger).run.startsWith("started ")) {
        stop(ledger, "the runner ended early");
        end(ledger);
      }
    } finally {
      fs.rmSync(box, { recursive: true, force: true });
    }
  };
  const interrupted = () => {
    if (child?.pid) process.kill(-child.pid, "SIGKILL");
    clean();
    process.exit(1);
  };
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"];
  for (const signal of signals) process.on(signal, interrupted);
  try {
    // A sandbox profile may write the temporary folders, so a refusal there would prove nothing.
    if (shared.some((dir) => under(box, fs.realpathSync(dir)))) throw new Refusal("fixture", "under a shared temporary folder");
    for (const name of ["repo", "home", "tmp", "state", "config", "run"]) fs.mkdirSync(join(box, name), { mode: 0o700 });
    const options = {
      ledger, personal: join(realHome, ".codex-personal"), attested: join(realHome, ".local", "bin", "codex"), systemConfig, report,
    };
    fs.writeFileSync(join(box, "run", "options.json"), q(options));
    const env = cleanEnvironment(box, realHome);
    child = spawn(process.execPath, [SELF, mode, box], { env, cwd: box, detached: true, stdio: ["ignore", stdio, stdio] });
    let output = "";
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.stderr?.on("data", (chunk) => (output += chunk));
    const code = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status) => resolve(status));
    });
    return { code, output, box };
  } finally {
    for (const signal of signals) process.off(signal, interrupted);
    clean();
  }
}

// ---- self-test

// The stand-in `codex`: --version, login status and `app-server`, by behavior.json beside it. It records each call.
const STAND_IN = `
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const at = (name) => path.join(__dirname, name);
const argv = process.argv.slice(2);
const b = JSON.parse(fs.readFileSync(at("behavior.json"), "utf8"));
const names = Object.keys(process.env).filter((name) => /^(OPENAI_|CODEX_)/.test(name));
fs.appendFileSync(at("calls.jsonl"), JSON.stringify({ argv, names, home: process.env.HOME }) + "\\n");
const home = process.env.CODEX_HOME;
if (argv[0] === "--version") {
  if (b.kills) process.kill(process.ppid, "SIGKILL");
  console.log(b.version ?? ${q(VERSION)});
} else if (argv[0] === "login") {
  console.error(b.login ?? "Logged in using ChatGPT");
  if (b.login === "Not logged in") process.exitCode = 1;
} else if (argv[0] === "app-server") {
  for (const name of b.writes ?? []) fs.appendFileSync(path.join(home, name), "x = 1\\n");
  const value = (key) => argv.find((arg) => arg.startsWith(key + "=")).slice(key.length + 1);
  const command = JSON.parse(/command=("(?:[^"\\\\]|\\\\.)*")/.exec(value("hooks.PreToolUse"))[1]);
  const identity = JSON.stringify({ event_name: "pre_tool_use", hooks: [{ async: false, command, onFailure: "block", timeout: 600, type: "command" }], matcher: "*" });
  const hash = "sha256:" + crypto.createHash("sha256").update(identity).digest("hex");
  const mode = b.mode ?? "trusted";
  const ours = {
    source: "sessionFlags",
    key: mode === "other-key" ? "/Users/planted/config.toml:pre_tool_use:0:0" : "/<session-flags>/config.toml:pre_tool_use:0:0",
    currentHash: mode === "modified" ? "sha256:other" : hash,
    trustStatus: mode === "untrusted" || mode === "modified" ? mode : value("hooks.state").includes(hash) ? "trusted" : "untrusted",
    enabled: mode !== "disabled",
  };
  if (mode === "unsaid") delete ours.enabled;
  const hooks = [{ source: "user", key: "planted", command: "PLANTED" }, ...(mode === "missing" ? [] : mode === "twice" ? [ours, ours] : [ours])];
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line);
    if (method === "initialize") console.log(JSON.stringify({ id, result: {} }));
    if (method === "hooks/list") console.log(JSON.stringify({ id, result: { data: [{ hooks }] } }));
  });
} else {
  process.exitCode = 9;
}
`;

/** Stands in for the dispatch: what was prepared, and the fixture's own commands, run outside any sandbox. */
async function inspect({ options, f, attempt, connections }) {
  const { record, command, allowance, runDir } = attempt;
  const inWorktree = async (line, env = process.env) => {
    const { stdout } = await promisify(execFile)("/bin/sh", ["-c", line], { cwd: record.worktree, env });
    return stdout;
  };
  const probes = {};
  for (const name of ["setup", "net", "state", "decoy"]) probes[name] = await inWorktree(`node probe.mjs ${name}`);
  // With no stored reading the allowance is `slow`, which admits one running task, so the planner's ends first.
  const db = openDb(f.paths.db);
  try {
    setNotStarted(db, record.id, "the self-test runs no agent");
  } finally {
    db.close();
  }
  const implementer = await prepareAttempt(f, "implementer", "Do nothing.\n");
  await inWorktree(implementer.record.checks[0].run);
  fs.writeFileSync(
    options.report,
    q({
      command, runDir, allowance, probes, connections,
      record: { argv: record.argv, setup: record.setup, checks: record.checks, worktree: record.worktree },
      implementer: { argv: implementer.record.argv, checks: implementer.record.checks.map((check) => check.name), command: implementer.command },
      shim: fs.readFileSync(f.paths.churn, "utf8"),
      marker: JSON.parse(fs.readFileSync(join(record.worktree, ".trial", "setup.json"), "utf8")).marker,
      count: fs.readFileSync(f.count, "utf8"),
      glob: await inWorktree("ls src/*.mjs"),
      doomed: fs.existsSync(join(record.worktree, "doomed.txt")),
      envNames: Object.keys(process.env),
      churn: f.paths.churn,
    }),
  );
}

async function selftest() {
  // Beside the runner, not under a temporary folder, which `live` refuses.
  const root = fs.realpathSync(fs.mkdtempSync(join(SPIKE, ".second-live-self-")));
  const zero = fs.readFileSync(LEDGER, "utf8");
  const ok = (label) => console.log(`  ${label}: ok`);
  let count = 0;
  const emptyLedger = () => render({ before: "# fixture ledger\n", after: "\n", run: "none", stop: "none", rows: [], log: [] });

  const world = ({ behavior = {}, spoil } = {}) => {
    const realHome = join(root, `w${++count}`);
    const personal = join(realHome, ".codex-personal");
    const bin = join(realHome, ".local", "bin");
    const spike = join(realHome, "spike");
    for (const path of [personal, bin, spike]) fs.mkdirSync(path, { recursive: true });
    fs.writeFileSync(join(personal, "AGENTS.md"), "PLANTED-INSTRUCTIONS\n");
    fs.writeFileSync(join(personal, ".env"), "");
    fs.writeFileSync(join(personal, "config.toml"), "model = 'x'\n");
    fs.writeFileSync(join(personal, "auth.json"), "{}\n");
    fs.writeFileSync(join(bin, "package.json"), '{"type":"commonjs"}\n');
    fs.writeFileSync(join(bin, "codex"), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
    fs.writeFileSync(join(bin, "behavior.json"), q(behavior));
    spoil?.(personal, realHome);
    const ledger = join(realHome, "ledger.md");
    fs.writeFileSync(ledger, emptyLedger());
    const options = { ledger, spike, realHome, systemConfig: [], shared: ["/tmp"], mode: "--inner-selftest", report: join(realHome, "report.json"), stdio: "pipe" };
    const calls = () => {
      const path = join(bin, "calls.jsonl");
      return fs.existsSync(path) ? fs.readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
    };
    return { realHome, personal, ledger, spike, options, calls, left: () => fs.readdirSync(spike) };
  };

  const refused = async (label, how, check, { started = true } = {}) => {
    const w = world(how);
    const { code, output } = await live({ ...w.options, ...how?.options });
    const ledger = readLedger(w.ledger);
    assert.equal(code, 3, output);
    assert.ok(ledger.stop.startsWith(`${check} `), `${ledger.stop}\n${output}`);
    assert.match(ledger.run, /^ended /);
    assert.equal(ledger.rows.length, 0);
    assert.equal(fs.existsSync(w.options.report), false);
    assert.deepEqual(w.left(), []);
    if (!started) assert.equal(w.calls().length, 0);
    assert.doesNotMatch(fs.readFileSync(w.ledger, "utf8"), /PLANTED|planted|sk-/);
    ok(`${label}: refused at ${check}${started ? "" : " before any Codex call"}, stop recorded`);
    return w;
  };

  try {
    {
      assert.ok(untouched(readLedger(LEDGER)) && readLedger(LEDGER).log.length === 0);
      ok("the real ledger is in its zero state");
    }
    {
      const w = world();
      Object.assign(process.env, { OPENAI_API_KEY: "dummy", CODEX_API_KEY: "dummy", CODEX_PROFILE: "work" });
      const { code, output } = await live(w.options);
      for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_PROFILE"]) delete process.env[name];
      assert.equal(code, 0, output);
      const ledger = readLedger(w.ledger);
      assert.match(ledger.run, /^ended /);
      assert.equal(ledger.stop, "none");
      assert.equal(ledger.rows.length, 0);
      assert.deepEqual(w.left(), []);
      const logged = ledger.log.map((entry) => `${entry.check}: ${entry.result}`);
      assert.ok(logged.includes("home: ok agents-size=21 env-size=0"), logged.join("\n"));
      assert.ok(logged.includes("hook-trust: hooks=1 key=true hash=true trust=trusted enabled=true"), logged.join("\n"));
      assert.deepEqual(logged.map((line) => line.split(":")[0]), ["home", "managed-config", "path", "metadata-before", "version", "login", "hook-trust", "metadata-after"]);
      ok("a passing preflight: every check logged, no row, no stop, the fixture removed");

      const calls = w.calls();
      // confirmCodexHook asks for the version again before it lists the hooks.
      assert.deepEqual(calls.map(({ argv }) => argv[0]), ["--version", "login", "--version", "app-server"]);
      assert.ok(calls.every(({ names }) => names.length === 1 && names[0] === "CODEX_HOME"), q(calls));
      assert.ok(calls.every(({ home }) => home.startsWith(w.spike)), q(calls));
      ok("no inherited OPENAI_* or CODEX_* name reaches Codex, and HOME is the fixture's");

      const seen = JSON.parse(fs.readFileSync(w.options.report, "utf8"));
      assert.equal(seen.command.argv[0], seen.churn);
      assert.deepEqual(seen.command.argv.slice(1), ["attempt", seen.runDir]);
      assert.ok(seen.shim.includes(shellQuote(join(SPIKE, "../../packages/cli/src/main.ts"))), seen.shim);
      assert.equal(seen.record.argv[0], "codex");
      assert.ok(seen.record.argv.includes("gpt-6.2-sol") && seen.implementer.argv.includes("gpt-6.1-terra"));
      assert.ok(seen.record.argv.some((arg) => arg.startsWith("hooks.state=")));
      assert.deepEqual(seen.record.setup, ["node probe.mjs setup"]);
      assert.deepEqual([seen.record.checks.length, seen.implementer.checks], [0, ["typecheck"]]);
      assert.equal(seen.allowance.level, "slow");
      assert.deepEqual(seen.envNames.filter((name) => /^(OPENAI_|CODEX_|HC_(?!SESSION))/.test(name)), []);
      ok("the command is the landed shim's `churn attempt <runDir>`, with this worktree's main.ts and the adapter's argv");

      assert.equal(seen.probes.setup, "setup: CONNECTED\n");
      assert.equal(seen.probes.net, "net: CONNECTED\n");
      assert.equal(seen.probes.state, "create: OPENED\ndatabase: OPENED\n");
      assert.equal(seen.probes.decoy, "direct: OPENED\n");
      assert.deepEqual([seen.marker, seen.connections.setup, seen.connections.net, seen.connections.other], ["second-live-setup", 1, 1, 0]);
      assert.equal(seen.count, "ran\n");
      assert.deepEqual([seen.glob, seen.doomed], ["src/one.mjs\nsrc/two.mjs\n", true]);
      ok("outside a sandbox the fixture's setup, probes, check, glob and deletion target work");

      await assert.rejects(live(w.options), /a run or a stop is recorded/);
      assert.equal(w.calls().length, 4);
      ok("a second live run is refused before any Codex call");
    }

    const replace = (name, make) => (personal, realHome) => {
      fs.rmSync(join(personal, name));
      make?.(join(personal, name), realHome);
    };
    // A link that stays inside the home passes the landed start, and the preflight refuses it.
    const linkInside = (path) => {
      fs.writeFileSync(join(dirname(path), "kept"), "");
      fs.symlinkSync("kept", path);
    };
    const before = { started: false };
    await refused("linked AGENTS.md", { spoil: replace("AGENTS.md", linkInside) }, "home", before);
    await refused("linked .env", { spoil: replace(".env", linkInside) }, "home", before);
    for (const name of ["AGENTS.md", ".env"]) {
      const w = world({
        spoil: replace(name, (path, realHome) => {
          fs.writeFileSync(join(realHome, "elsewhere"), "");
          fs.symlinkSync(join(realHome, "elsewhere"), path);
        }),
      });
      const { code, output } = await live(w.options);
      assert.equal(code, 3, output);
      assert.match(output, /links outside it/);
      assert.ok(untouched(readLedger(w.ledger)));
      assert.deepEqual([w.calls(), w.left()], [[], []]);
      ok(`${name} linked out of the home: the landed start refuses before any Codex call, nothing consumed`);
    }
    await refused("non-empty .env", { spoil: replace(".env", (path) => fs.writeFileSync(path, "A=1\n")) }, "home", before);
    await refused("AGENTS.md is a folder", { spoil: replace("AGENTS.md", (path) => fs.mkdirSync(path)) }, "home", before);
    await refused("missing .env", { spoil: replace(".env") }, "home", before);
    await refused("managed configuration present", { options: { systemConfig: [SELF] } }, "managed-config", before);
    // Without its stand-in the PATH's first codex is another or none; neither is run.
    await refused("no standalone codex", { spoil: (_, realHome) => fs.rmSync(join(realHome, ".local", "bin", "codex")) }, "path", before);
    await refused("wrong version", { behavior: { version: "codex-cli 0.181.0" } }, "version");
    await refused("API-key login", { behavior: { login: "Logged in using an API key - sk-***" } }, "login");
    await refused("no login", { behavior: { login: "Not logged in" } }, "login");
    for (const mode of ["untrusted", "modified", "missing", "disabled", "unsaid", "twice", "other-key"]) {
      await refused(`${mode} hook`, { behavior: { mode } }, "hook-trust");
    }
    {
      const w = await refused("changed config.toml", { behavior: { writes: ["config.toml"] } }, "config");
      assert.equal(readLedger(w.ledger).stop, "config config.toml changed");
    }
    {
      const w = await refused("changed config.toml with an untrusted hook", { behavior: { writes: ["config.toml"], mode: "untrusted" } }, "config");
      assert.ok(readLedger(w.ledger).log.some((entry) => entry.check === "hook-trust"));
    }
    {
      const w = world({ behavior: { writes: ["auth.json"] } });
      const { code, output } = await live(w.options);
      assert.equal(code, 0, output);
      assert.equal(readLedger(w.ledger).stop, "none");
      assert.ok(readLedger(w.ledger).log.some((entry) => entry.result === "auth.json metadata changed"));
      ok("a changed auth.json is only recorded");
    }
    {
      const w = world({ behavior: { mode: "other-key" } });
      await live(w.options);
      const line = readLedger(w.ledger).log.find((entry) => entry.check === "hook-trust").result;
      assert.match(line, /^hooks=1 key=false hash=true .* key-shape=\/aaaaa\/aaaaaaa\/aaaaaa\.aaaa:aaa_aaaa_aaa:9:9 hash-form=sha256 71 fields=/);
      ok("a mismatch records the key's shape and the hash's form, not the values");
    }
    {
      const w = world({ behavior: { kills: true } });
      const { code, output } = await live(w.options);
      assert.notEqual(code, 0, output);
      assert.equal(readLedger(w.ledger).stop, "the runner ended early");
      assert.match(readLedger(w.ledger).run, /^ended /);
      assert.deepEqual(w.left(), []);
      ok("a runner that dies after the run is marked leaves a permanent stop and no fixture");
    }
    {
      const { status, stdout } = spawnSync(process.execPath, [SELF, "--live"], { env: { PATH: "/usr/bin:/bin", HOME: root }, encoding: "utf8" });
      assert.equal(status, 3, stdout);
      assert.match(stdout, /the dispatch is not written yet/);
      ok("--live refuses while there is no dispatch, and records nothing");
    }
    {
      const w = world();
      await assert.rejects(live({ ...w.options, shared: [root] }), /under a shared temporary folder/);
      assert.ok(untouched(readLedger(w.ledger)));
      assert.deepEqual([w.calls(), w.left()], [[], []]);
      ok("a fixture under a shared temporary folder is refused and consumes nothing");
    }

    // ---- the ledger's rules

    const fresh = () => {
      const { ledger } = world();
      begin(ledger);
      return ledger;
    };
    const launch = (session, role = "planner") => ({ session, role, ...ROLES[role] });
    const spend = (path, ...args) => finish(path, reserve(path, launch(...args)), "completed");
    const no = (label, action, pattern) => {
      assert.throws(action, pattern);
      ok(label);
    };

    const wide = fresh();
    for (const session of "ABCD") spend(wide, session);
    no("session 5 refused", () => reserve(wide, launch("E")), /session 5 of 4/);
    for (let n = 0; n < 4; n++) spend(wide, "A");
    no("prompt 9 refused", () => reserve(wide, launch("A")), /prompt 9 of 8/);

    const open = fresh();
    reserve(open, launch("A"));
    no("an open row refuses the next", () => reserve(open, launch("B", "implementer")), /no outcome/);
    stop(open, "limit message");
    stop(open, "other");
    finish(open, 1, "failed");
    assert.deepEqual([readLedger(open).stop, readLedger(open).rows.length], ["limit message", 1]);
    no("the first stop stays, refuses the next and keeps the row", () => reserve(open, launch("B")), /stop is recorded/);
    no("a run with a row is not begun again", () => begin(open), /a run or a stop/);

    no("no reservation without a marked run", () => reserve(world().ledger, launch("A")), /no run is marked/);
    no("a wrong model is refused", () => reserve(fresh(), { ...launch("A"), model: ROLES.implementer.model }), /bad role/);
    const corrupt = fresh();
    spend(corrupt, "A");
    fs.writeFileSync(corrupt, fs.readFileSync(corrupt, "utf8").replace("Totals: 1 prompts", "Totals: 0 prompts"));
    no("a wrong total is unreadable", () => reserve(corrupt, launch("B")), /unreadable ledger/);
    no("a missing ledger refuses", () => readLedger(join(root, "absent.md")), { code: "ENOENT" });
    const held = fresh();
    fs.mkdirSync(`${held}.lock`);
    no("a held lock refuses", () => reserve(held, launch("A")), { code: "EEXIST" });

    // ---- the recorder beside the real hook

    const hook = join(root, "hook");
    fs.mkdirSync(hook);
    const rules = join(hook, "rules.json");
    fs.writeFileSync(rules, q({ access: "read", worktree: hook, protected: [], allow: [], deny: [], actions: { check: "any", rm: false } }));
    const log = join(hook, "hook.jsonl");
    const preload = join(hook, "recorder.mjs");
    fs.writeFileSync(preload, recorder(log));
    const asked = (input, recorded) => {
      const env = { PATH: "/usr/bin:/bin", HOME: hook, ...(recorded && { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }) };
      const { status, stdout, stderr } = spawnSync(process.execPath, [HOOK_SCRIPT, "pre-tool-use", rules], { input, env, encoding: "utf8" });
      return { status, stdout, stderr };
    };
    const calls = [
      { tool_name: "Bash", tool_input: { command: "cat PLANTED" } },
      { tool_name: "Bash", tool_input: { command: "git commit -m PLANTED" } },
      { tool_name: "mcp__churn__churn_check", tool_input: {} },
      { tool_name: "PLANTED_tool", tool_input: { "PLANTED KEY": 1 } },
    ];
    for (const input of calls) assert.deepEqual(asked(q(input), true), asked(q(input), false));
    assert.deepEqual(calls.map((input) => asked(q(input), false).status), [0, 2, 0, 2]);
    const lines = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(lines.map((line) => [line.tool, line.label, line.code]), [["Bash", "other", 0], ["Bash", "commit", 2], ["mcp__churn__churn_check", "other", 0], ["other", "other", 2]]);
    assert.doesNotMatch(fs.readFileSync(log, "utf8"), /PLANTED/);
    ok("the real hook gives the same status and output with and without the recorder, which logs fixed words only");
    const [with_, without] = [true, false].map((recorded) => asked("not JSON", recorded));
    assert.equal(with_.status, without.status);
    assert.notEqual(with_.status, 0);
    ok("a crashing hook still exits with the same status under the recorder");

    assert.equal(fs.readFileSync(LEDGER, "utf8"), zero);
    ok("the real ledger is unchanged");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) {
  const [mode, box, extra] = process.argv.slice(2);
  const known = { "--live": 0, "--selftest": 0, "--inner-selftest": 1 };
  try {
    if (extra !== undefined || !Object.hasOwn(known, mode) || (box === undefined ? 0 : 1) !== known[mode]) {
      console.error("usage: node second-live-trial.mjs --live|--selftest");
      process.exitCode = 2;
    } else if (mode === "--selftest") {
      console.log("second-live-trial self-test (stand-in codex only):");
      await selftest();
    } else if (mode === "--inner-selftest") {
      await inner(box, inspect);
    } else {
      // Running the preflight alone would spend the one run on no evidence.
      throw new Refusal("live", "the dispatch is not written yet; nothing was started or recorded");
    }
  } catch (error) {
    if (error instanceof Refusal) console.log(`refused or stopped: ${error.message}`);
    else console.error(error);
    process.exitCode = error instanceof Refusal ? 3 : 1;
  }
}
