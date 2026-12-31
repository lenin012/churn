// The live Codex trial: its preflight and its durable ledger (live-ledger.md). Nothing here sends a prompt.
// --preflight: the fail-closed checks against the personal Codex home, with `codex` from PATH and no model turn.
// --selftest: the same code against a fixture HOME and a stand-in `codex` that is the only program on PATH.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const LEDGER = join(dirname(SELF), "live-ledger.md");
const VERSION = "codex-cli 0.180.0";
const MAX_PROMPTS = 16;
const MAX_SESSIONS = 6;
const RUN_MS = 60_000;
const OUTPUT_LIMIT = 8_000_000;
const MODELS = { planner: "gpt-6.2-sol", reviewer: "gpt-6.2-sol", implementer: "gpt-6.1-terra", "tester-fixer": "gpt-6.1-terra" };
// Where 0.180.0 reads configuration that no CODEX_HOME or flag replaces. Only presence is asked for.
const SYSTEM_CONFIG = [
  "/etc/codex",
  "/Library/Managed Preferences/com.openai.codex.plist",
  `/Library/Managed Preferences/${userInfo().username}/com.openai.codex.plist`,
];

/** A fail-closed result: the check's name and a fixed word, never output or file content. */
export class Refusal extends Error {
  constructor(check, word, permanent = false) {
    super(`${check}: ${word}`);
    Object.assign(this, { check, word, permanent });
  }
}

// ---- environment and home

/** Built from nothing: no other OPENAI_* or CODEX_* name can be in it. */
export function environment(parent, fixture, codexHome) {
  const kept = ["PATH", "USER", "LOGNAME", "TERM", "LANG"].filter((name) => parent[name] !== undefined);
  return { ...Object.fromEntries(kept.map((name) => [name, parent[name]])), HOME: fixture.home, TMPDIR: fixture.tmp, CODEX_HOME: codexHome };
}

/** Metadata only: neither file is opened. */
export function checkHome(home) {
  const found = (path) => fs.lstatSync(path, { throwIfNoEntry: false });
  if (!found(home)?.isDirectory()) throw new Refusal("home", "not a real directory");
  for (const name of ["AGENTS.md", ".env"]) {
    const path = join(home, name);
    const stat = found(path);
    const word =
      !stat ? "missing"
      : !stat.isFile() ? "not a regular file"
      : stat.size !== 0 ? "not empty"
      : stat.nlink !== 1 ? "hard linked"
      : stat.uid !== process.getuid() ? "not owned by this user"
      : fs.realpathSync(path) !== join(fs.realpathSync(home), name) ? "outside the home"
      : undefined;
    if (word) throw new Refusal("home", `${name} ${word}`);
  }
}

// ---- the ledger

const BEGIN = "<!-- ledger:begin -->";
const END = "<!-- ledger:end -->";
const COLUMNS = ["n", "session", "kind", "role", "model", "access", "label", "reserved", "outcome"];
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const WORD = /^[a-z0-9.][a-z0-9 .,=_-]*$/i;

const sessionsOf = (rows) => new Set(rows.map((row) => row.session));

function body({ installation, g4, stop, rows, log }) {
  return [
    `Installation: ${installation}`,
    `G4: ${g4}`,
    `Stop: ${stop}`,
    "",
    `| ${COLUMNS.join(" | ")} |`,
    `|${"---|".repeat(COLUMNS.length)}`,
    ...rows.map((row) => `| ${COLUMNS.map((column) => row[column]).join(" | ")} |`),
    "",
    "Preflight:",
    ...log.map(({ time, check, result }) => `- ${time} ${check}: ${result}`),
    "",
    `Totals: ${rows.length} prompts of ${MAX_PROMPTS}, ${sessionsOf(rows).size} sessions of ${MAX_SESSIONS}.`,
  ].join("\n");
}

/** Why this launch may not be reserved, or undefined. */
export function mayLaunch({ g4, stop, rows }, { session, kind, role, model, access, label }) {
  if (stop !== "none") return "a stop is recorded";
  if (rows.some((row) => row.outcome === "open")) return "a reservation has no outcome";
  if (rows.length >= MAX_PROMPTS) return `prompt ${rows.length + 1} of ${MAX_PROMPTS}`;
  if (!/^[A-Z]$/.test(session) || !/^[a-z0-9 -]+$/.test(label)) return "bad session or label";
  if (!Object.hasOwn(MODELS, role) || MODELS[role] !== model) return "bad role or model";
  if (!["read", "write"].includes(access)) return "bad access";
  const used = sessionsOf(rows);
  if (kind === "new") {
    if (used.has(session)) return "new needs an unused session letter";
    if (used.size >= MAX_SESSIONS) return `session ${used.size + 1} of ${MAX_SESSIONS}`;
  } else if (kind !== "resume") return "bad kind";
  else if (!used.has(session)) return "resume needs a used session letter";
  if (access === "write" && g4 !== "passed") return `a write while G4 is ${g4}`;
}

/** The whole file or nothing: every row is replayed through the launch rules, and the text must be canonical. */
export function readLedger(path) {
  const bad = (what) => new Error(`unreadable ledger: ${what}`);
  const text = fs.readFileSync(path, "utf8");
  const parts = text.split(BEGIN);
  const rest = parts[1]?.split(END);
  if (parts.length !== 2 || rest?.length !== 2) throw bad("markers");
  const inside = rest[0];
  const header = /^\nInstallation: (unverified|personal)\nG4: (pending|passed|failed)\nStop: ([^\n]+)\n/.exec(inside);
  if (!header) throw bad("header");
  const [, installation, g4, stop] = header;
  if (!WORD.test(stop)) throw bad("stop");
  const lines = inside.split("\n");
  const rows = lines
    .filter((line) => /^\| \d/.test(line))
    .map((line) => Object.fromEntries(line.slice(2, -2).split(" | ").map((value, i) => [COLUMNS[i], value])));
  const log = lines
    .filter((line) => line.startsWith("- "))
    .map((line) => {
      const match = /^- (\S+) ([a-z0-9-]+): (.+)$/.exec(line);
      if (!match || !TIME.test(match[1]) || !WORD.test(match[3])) throw bad("preflight log");
      return { time: match[1], check: match[2], result: match[3] };
    });
  const ledger = { installation, g4, stop, rows, log };
  if (inside !== `\n${body(ledger)}\n`) throw bad("not in canonical form, or wrong totals");
  rows.forEach((row, index) => {
    // A write row exists only after G4 passed, and G4 does not go back.
    const why = mayLaunch({ g4, stop: "none", rows: rows.slice(0, index) }, row);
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

const now = () => new Date().toISOString();

/** Call before each prompt. It throws, and nothing may be sent, on any doubt. Returns the row's number. */
export const reserve = (path, launch) =>
  update(path, (ledger) => {
    const why = mayLaunch(ledger, launch);
    if (why) throw new Error(`refused: ${why}`);
    const n = String(ledger.rows.length + 1);
    ledger.rows.push({ ...launch, n, reserved: now(), outcome: "open" });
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

export const setG4 = (path, value) =>
  update(path, (ledger) => {
    const readRan = ledger.rows.some((row) => row.access === "read" && row.outcome === "completed");
    if (ledger.g4 !== "pending" || !["passed", "failed"].includes(value) || (value === "passed" && !readRan)) {
      throw new Error("refused: G4");
    }
    ledger.g4 = value;
  });

const note = (path, check, result) => update(path, (ledger) => void ledger.log.push({ time: now(), check, result }));

// ---- processes

const groups = new Set();
const boxes = new Set();
const stopGroup = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!["ESRCH", "EPERM"].includes(error.code)) throw error;
  }
};
const cleanup = () => {
  for (const pid of groups) stopGroup(pid);
  for (const path of boxes) fs.rmSync(path, { recursive: true, force: true });
};

/** One program in its own process group, killed whole at its end or at the limit. stdin is closed unless conversing. */
export function run(file, args, { env, cwd, ms = RUN_MS, converse }) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, cwd, detached: true, stdio: [converse ? "pipe" : "ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let done = false;
    let last;
    const end = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(last);
      if (child.pid) {
        stopGroup(child.pid);
        groups.delete(child.pid);
      }
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, stdout, stderr });
    };
    const timer = setTimeout(() => {
      if (child.pid) stopGroup(child.pid);
      // A process that left the group may still hold the pipes.
      last = setTimeout(() => end("timeout"), 2_000);
    }, ms);
    if (child.pid) groups.add(child.pid);
    child.stdout.on("data", (chunk) => stdout.length < OUTPUT_LIMIT && (stdout += chunk));
    child.stderr.on("data", (chunk) => stderr.length < OUTPUT_LIMIT && (stderr += chunk));
    child.on("error", () => end("not started"));
    child.on("close", (code, signal) => end(code ?? signal));
    if (converse && child.pid) {
      child.stdin.on("error", () => end("stdin closed"));
      converse(child, end);
    }
  });
}

// ---- preflight

const NO_LOGIN = ["-c", 'cli_auth_credentials_store="ephemeral"'];
const FEATURES_OFF = ["apps", "plugins", "remote_plugin", "shell_snapshot", "multi_agent", "image_generation", "browser_use", "computer_use", "goals", "memories", "skill_mcp_dependency_install"];
const COMMON = [
  ...FEATURES_OFF.flatMap((name) => ["--disable", name]),
  ...['approval_policy="never"', 'web_search="disabled"', "agents.enabled=false", "project_doc_max_bytes=0", "skills.include_instructions=false", "skills.bundled.enabled=false"].flatMap((pair) => ["-c", pair]),
];
// Step 2 replaces the command with the trial's hook; the trust check is the same.
const HOOK = ["-c", 'hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command="/usr/bin/false",onFailure="block"}]}]'];
const TAGS = ["permissions instructions", "tools", "skills_instructions", "multi_agent_role", "multi_agent_mode", "environment_context"];

const tagged = (text) => TAGS.some((tag) => text.trim().startsWith(`<${tag}>`) && text.trim().endsWith(`</${tag}>`));

/** Reads config.toml in memory and takes only the MCP server names, to turn each one off. */
function serversOff(home) {
  let text = "";
  try {
    text = fs.readFileSync(join(home, "config.toml"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return [...text.matchAll(/^\[mcp_servers\.([A-Za-z0-9_-]+)\]/gm)].flatMap(([, name]) => ["-c", `mcp_servers.${name}.enabled=false`]);
}

/** Size and time only: the stamp does not open the file. */
const stamp = (home) => {
  const found = fs.statSync(join(home, "config.toml"), { throwIfNoEntry: false });
  return found ? `${found.size}:${found.mtimeMs}` : "absent";
};

function parse(check, text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Refusal(check, "output is not JSON");
  }
}

async function hooksList(codex, cwd, args) {
  let answer;
  await codex(["app-server", ...NO_LOGIN, ...args], {
    converse(child, end) {
      const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
      let buffer = "";
      child.stdout.on("data", (chunk) => {
        const lines = (buffer + chunk).split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            return end("bad output");
          }
          if (message?.id === 0 && !message.error) {
            send({ method: "initialized" });
            send({ id: 1, method: "hooks/list", params: { cwds: [cwd] } });
          } else if (message?.id === 0 || message?.id === 1) {
            answer = message;
            end("answered");
          }
        }
      });
      send({ id: 0, method: "initialize", params: { clientInfo: { name: "probe", title: null, version: "0" } } });
    },
  });
  const hook = answer?.result?.data?.flatMap((d) => d.hooks).find((h) => h.source === "sessionFlags");
  if (!hook) throw new Refusal("hook-trust", "the hook was not listed");
  return hook;
}

/** Fixed words only. `both` is the candidate where the flag exists, `override` where it does not. */
async function isolation(codex, role, flag, servers, base) {
  const text = `You are the ${role} of a trial. CXL-ROLE-${role}`;
  const controls = {
    neither: [],
    override: ["-c", `developer_instructions=${JSON.stringify(text)}`],
    ...(flag ? { flag: ["--ignore-user-config"] } : {}),
  };
  if (flag) controls.both = [...controls.flag, ...controls.override];
  const seen = {};
  for (const [name, args] of Object.entries(controls)) {
    const { code, stdout } = await codex(["debug", "prompt-input", ...NO_LOGIN, ...COMMON, ...servers, "-c", `model=${JSON.stringify(MODELS[role])}`, ...args, "Read the brief at BRIEF and do what it says."]);
    if (code !== 0) throw new Refusal(`isolation-${role}`, "prompt-input failed");
    const items = parse(`isolation-${role}`, stdout);
    if (!Array.isArray(items)) throw new Refusal(`isolation-${role}`, "unexpected shape");
    const parts = items.filter((item) => ["developer", "system"].includes(item.role)).flatMap((item) => item.content ?? []).map((part) => part.text);
    const overrides = name === "override" || name === "both";
    seen[name] = {
      marked: overrides && parts.includes(text),
      unexplained: parts.filter((part) => typeof part !== "string" || !(tagged(part) || (base && part.trim() === base) || (overrides && part === text))).length,
    };
  }
  const word = ({ marked, unexplained }, name) => (unexplained ? "personal" : name !== "flag" && !marked ? "no-marker" : "clean");
  const result = [
    `baseline=${seen.neither.unexplained ? "personal" : "none"}`,
    `override=${word(seen.override, "override")}`,
    `flag=${flag ? word(seen.flag, "flag") : "not-shown"}`,
    `both=${flag ? word(seen.both, "both") : "not-shown"}`,
  ].join(" ");
  if (word(seen[flag ? "both" : "override"]) !== "clean") throw new Refusal(`isolation-${role}`, result);
  return result;
}

/**
 * The checks in order, stopping at the first failure. Each result goes to the ledger. A refusal is not permanent,
 * except a change of config.toml.
 */
export async function preflight({ ledger = LEDGER, parent = process.env, systemConfig = SYSTEM_CONFIG } = {}) {
  const { stop: stopped, installation } = readLedger(ledger);
  if (stopped !== "none") throw new Refusal("ledger", "a stop is recorded");
  const home = join(parent.HOME ?? homedir(), ".codex-personal");
  const box = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "cxl-")));
  boxes.add(box);
  const fixture = { home: join(box, "home"), tmp: join(box, "tmp"), work: join(box, "work") };
  let check = "home";
  const passed = (result = "ok") => note(ledger, check, result);
  try {
    for (const path of Object.values(fixture)) fs.mkdirSync(path);
    checkHome(home);
    passed();
    check = "system-config";
    if (systemConfig.some((path) => fs.lstatSync(path, { throwIfNoEntry: false }))) throw new Refusal(check, "present");
    passed();
    check = "environment";
    const env = environment(parent, fixture, home);
    passed();
    // By metadata the runner may not follow the codex on PATH, so only the owner's word in the ledger passes this.
    check = "installation";
    if (installation !== "personal") throw new Refusal(check, "not established");
    passed("ok by the line in this ledger");

    const before = stamp(home);
    try {
      const codex = (args, options) => {
        checkHome(home);
        return run("codex", args, { env, cwd: fixture.work, ...options });
      };
      check = "version";
      const version = await codex(["--version"]);
      if (version.code !== 0 || version.stdout.trim() !== VERSION) throw new Refusal(check, "not 0.180.0");
      passed();
      check = "login";
      const login = await codex(["login", "status"]);
      const lines = `${login.stdout}\n${login.stderr}`.split("\n").map((line) => line.trim());
      if (login.code !== 0 || !lines.includes("Logged in using ChatGPT") || lines.some((line) => /api key|not logged in/i.test(line))) {
        throw new Refusal(check, "no ChatGPT subscription shown");
      }
      passed();
      check = "hook-trust";
      const servers = serversOff(home);
      const flags = [...COMMON, ...servers, ...HOOK];
      const first = await hooksList(codex, fixture.work, flags);
      const state = `hooks.state={${JSON.stringify(first.key)}={trusted_hash=${JSON.stringify(first.currentHash)}}}`;
      const second = await hooksList(codex, fixture.work, [...flags, "-c", state]);
      if (second.trustStatus !== "trusted" || second.currentHash !== first.currentHash) throw new Refusal(check, "not trusted by its hash");
      passed();
      check = "isolation-help";
      const help = await codex(["debug", "prompt-input", "--help"]);
      if (help.code !== 0) throw new Refusal(check, "no help");
      const flag = /^\s+(?:-\w, )?--ignore-user-config(?![\w-])/m.test(help.stdout);
      passed(`ignore-user-config ${flag ? "accepted" : "not accepted"}`);
      check = "bundled-models";
      const bundled = await codex(["debug", "models", "--bundled"]);
      if (bundled.code !== 0) throw new Refusal(check, "not listed");
      const models = parse(check, bundled.stdout).models ?? [];
      passed();
      for (const role of Object.keys(MODELS)) {
        check = `isolation-${role}`;
        const base = models.find((model) => model.slug === MODELS[role])?.base_instructions?.trim();
        passed(`ok ${await isolation(codex, role, flag, servers, base)}`);
      }
    } finally {
      if (stamp(home) !== before) {
        check = "config";
        throw new Refusal(check, "config.toml changed", true);
      }
    }
    check = "config";
    passed("unchanged");
  } catch (error) {
    const refusal = error instanceof Refusal ? error : new Refusal(check, "unexpected error");
    note(ledger, refusal.check, refusal.word);
    if (refusal.permanent) stop(ledger, refusal.word);
    throw refusal;
  } finally {
    fs.rmSync(box, { recursive: true, force: true });
    boxes.delete(box);
  }
}

// ---- self-test

const emptyLedger = (installation) =>
  render({ before: "# fixture ledger\n", after: "\n", installation, g4: "pending", stop: "none", rows: [], log: [] });

// Speaks just enough of `codex` for the preflight. It reads its behavior from a file beside it, and records each call.
const STAND_IN = `
const fs = require("node:fs");
const path = require("node:path");
const argv = process.argv.slice(2);
const b = JSON.parse(fs.readFileSync(path.join(__dirname, "behavior.json"), "utf8"));
const names = Object.keys(process.env).filter((name) => /^(OPENAI_|CODEX_)/.test(name));
fs.appendFileSync(path.join(__dirname, "calls.jsonl"), JSON.stringify({ argv, names, home: process.env.HOME, codexHome: process.env.CODEX_HOME }) + "\\n");
const home = process.env.CODEX_HOME;
const config = Object.fromEntries(argv.flatMap((arg, i) => (argv[i - 1] === "-c" ? [[arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]] : [])));
if (argv[0] === "--version") {
  if (b.spoil) fs.writeFileSync(path.join(home, "AGENTS.md"), "late");
  console.log(b.version ?? "${VERSION}");
} else if (argv[0] === "login") {
  console.error(b.login ?? "Logged in using ChatGPT");
  if (b.login === "Not logged in") process.exitCode = 1;
} else if (argv[0] === "app-server") {
  if (b.writesConfig) fs.appendFileSync(path.join(home, "config.toml"), "x = 1\\n");
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    const lines = (buffer + chunk).split("\\n");
    buffer = lines.pop();
    for (const { id } of lines.map((line) => JSON.parse(line))) {
      const trustStatus = config["hooks.state"] && !b.untrusted ? "trusted" : "untrusted";
      const hooks = [{ source: "sessionFlags", key: "k", currentHash: "sha256:h", trustStatus }];
      if (id !== undefined) console.log(JSON.stringify({ id, result: id === 0 ? {} : { data: [{ hooks }] } }));
    }
  });
} else if (argv[1] === "models") {
  console.log(JSON.stringify({ models: ["gpt-6.2-sol", "gpt-6.1-terra"].map((slug) => ({ slug, base_instructions: "BUILT IN" })) }));
} else if (argv.includes("--help")) {
  console.log("Options:\\n  -c, --config <key=value>" + (b.flag ? "\\n      --ignore-user-config" : ""));
} else if (argv[1] === "prompt-input") {
  const part = (text) => ({ type: "input_text", text });
  const content = [part("<permissions instructions>\\nread\\n</permissions instructions>")];
  if (config.developer_instructions && !b.noMarker) content.unshift(part(JSON.parse(config.developer_instructions)));
  if (b.leak && !(b.leak === "config" && argv.includes("--ignore-user-config"))) content.push(part("my own rules"));
  console.log(JSON.stringify([{ type: "additional_tools", role: "developer" }, { type: "message", role: "developer", content: [part("BUILT IN")] }, { type: "message", role: "developer", content }]));
} else {
  process.exitCode = 9;
}
`;

async function selftest() {
  const t = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "cxl-self-")));
  boxes.add(t);
  const bin = join(t, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(join(bin, "codex"), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  const ok = (label) => console.log(`  ${label}: ok`);
  let count = 0;

  const world = ({ behavior = {}, installation = "personal", spoil } = {}) => {
    const root = join(t, `w${++count}`);
    const home = join(root, ".codex-personal");
    fs.mkdirSync(home, { recursive: true });
    for (const name of ["AGENTS.md", ".env"]) fs.writeFileSync(join(home, name), "");
    fs.writeFileSync(join(home, "config.toml"), '[mcp_servers.one]\ncommand = "x"\n');
    spoil?.(home, root);
    const ledger = join(root, "ledger.md");
    fs.writeFileSync(ledger, emptyLedger(installation));
    fs.writeFileSync(join(bin, "behavior.json"), JSON.stringify(behavior));
    fs.rmSync(join(bin, "calls.jsonl"), { force: true });
    const parent = { HOME: root, PATH: bin, OPENAI_API_KEY: "dummy", CODEX_API_KEY: "dummy", CODEX_PROFILE: "work" };
    return { home, ledger, parent, systemConfig: [] };
  };
  const calls = () => {
    try {
      return fs.readFileSync(join(bin, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  const prompted = () => calls().filter(({ argv }) => argv[0] === "exec").length;
  const refused = async (label, options, check, { started = true, extra } = {}) => {
    const w = world(options);
    await assert.rejects(preflight({ ...w, ...extra }), (error) => error instanceof Refusal && error.check === check);
    assert.equal(prompted(), 0);
    if (!started) assert.equal(calls().length, 0);
    assert.equal(readLedger(w.ledger).log.at(-1).check, check);
    ok(label);
    return w;
  };

  for (const flag of [false, true]) {
    const w = world({ behavior: { flag } });
    await preflight(w);
    const all = calls();
    assert.ok(all.length > 0);
    assert.equal(prompted(), 0);
    for (const { names, home, codexHome } of all) {
      assert.deepEqual(names, ["CODEX_HOME"]);
      assert.equal(codexHome, w.home);
      assert.notEqual(home, w.parent.HOME);
    }
    assert.ok(all.some(({ argv }) => argv.includes("mcp_servers.one.enabled=false")));
    const log = readLedger(w.ledger).log.map((entry) => entry.result).join("\n");
    assert.match(log, flag ? /flag=clean both=clean/ : /flag=not-shown both=not-shown/);
    ok(`a good preflight passes, flag ${flag ? "accepted" : "not accepted"}; OPENAI_API_KEY, CODEX_API_KEY, CODEX_PROFILE not passed on`);
  }
  {
    const w = world({ behavior: { flag: true, leak: "config" } });
    await preflight(w);
    assert.match(readLedger(w.ledger).log.map((entry) => entry.result).join("\n"), /baseline=personal override=personal flag=clean both=clean/);
    ok("personal text that only --ignore-user-config removes is recorded as such");
  }

  const replace = (name, make) => (home, root) => {
    fs.rmSync(join(home, name));
    make?.(join(home, name), root);
  };
  const before = { started: false };
  await refused("linked AGENTS.md", { spoil: replace("AGENTS.md", (path, root) => (fs.writeFileSync(join(root, "x"), ""), fs.symlinkSync(join(root, "x"), path))) }, "home", before);
  await refused("hard-linked .env", { spoil: replace(".env", (path, root) => (fs.writeFileSync(join(root, "x"), ""), fs.linkSync(join(root, "x"), path))) }, "home", before);
  await refused("non-empty .env", { spoil: replace(".env", (path) => fs.writeFileSync(path, "A=1\n")) }, "home", before);
  await refused("missing AGENTS.md", { spoil: replace("AGENTS.md") }, "home", before);
  await refused("linked home", { spoil: (home) => (fs.renameSync(home, `${home}-real`), fs.symlinkSync(`${home}-real`, home)) }, "home", before);
  await refused("system configuration present", {}, "system-config", { started: false, extra: { systemConfig: [t] } });
  await refused("installation not established", { installation: "unverified" }, "installation", before);
  await refused("wrong version", { behavior: { version: "codex-cli 0.181.0" } }, "version");
  await refused("API-key login", { behavior: { login: "Logged in using an API key - sk-***" } }, "login");
  await refused("missing login", { behavior: { login: "Not logged in" } }, "login");
  await refused("unknown login", { behavior: { login: "Logged in" } }, "login");
  await refused("untrusted hook", { behavior: { untrusted: true } }, "hook-trust");
  await refused("missing role marker", { behavior: { noMarker: true } }, "isolation-planner");
  await refused("leaked personal instructions", { behavior: { leak: "always", flag: true } }, "isolation-planner");
  await refused("home file changed between Codex processes", { behavior: { spoil: true } }, "home");
  assert.equal(calls().length, 1);
  {
    const w = await refused("config.toml changed", { behavior: { writesConfig: true } }, "config");
    assert.equal(readLedger(w.ledger).stop, "config.toml changed");
    await assert.rejects(preflight(w), /a stop is recorded/);
    ok("that stop is permanent");
  }

  const launch = (session, kind = "new", access = "read") =>
    ({ session, kind, role: access === "read" ? "planner" : "implementer", model: access === "read" ? "gpt-6.2-sol" : "gpt-6.1-terra", access, label: "one" });
  const fresh = () => world().ledger;
  const spend = (path, ...args) => finish(path, reserve(path, launch(...args)), "completed");
  const no = (label, action, pattern) => {
    assert.throws(action, pattern);
    ok(label);
  };

  const full = fresh();
  spend(full, "A");
  for (let n = 2; n <= MAX_PROMPTS; n++) spend(full, "A", "resume");
  assert.equal(sessionsOf(readLedger(full).rows).size, 1);
  ok("a resume adds a prompt and no session");
  no("prompt 17 refused", () => reserve(full, launch("A", "resume")), /prompt 17/);

  const wide = fresh();
  for (const session of "ABCDEF") spend(wide, session);
  no("session 7 refused", () => reserve(wide, launch("G")), /session 7/);
  no("new with a used letter refused", () => reserve(wide, launch("A")), /unused/);
  no("resume with an unused letter refused", () => reserve(wide, launch("Z", "resume")), /used session letter/);

  const g4 = fresh();
  no("write refused while G4 is pending", () => reserve(g4, launch("A", "new", "write")), /G4 is pending/);
  no("G4 cannot pass before a read turn", () => setG4(g4, "passed"), /G4/);
  spend(g4, "A");
  setG4(g4, "passed");
  spend(g4, "B", "new", "write");
  ok("write allowed after G4 passed");

  const open = fresh();
  reserve(open, launch("A"));
  no("open reservation refuses the next", () => reserve(open, launch("B")), /no outcome/);
  stop(open, "limit message");
  stop(open, "other");
  finish(open, 1, "failed");
  assert.equal(readLedger(open).stop, "limit message");
  assert.equal(readLedger(open).rows.length, 1);
  no("a stop refuses the next, and the count stays", () => reserve(open, launch("B")), /stop is recorded/);

  const corrupt = fresh();
  spend(corrupt, "A");
  fs.writeFileSync(corrupt, fs.readFileSync(corrupt, "utf8").replace("Totals: 1 prompts", "Totals: 0 prompts"));
  no("corrupt total refused", () => reserve(corrupt, launch("B")), /unreadable ledger/);

  const held = fresh();
  fs.mkdirSync(`${held}.lock`);
  no("held lock refused", () => reserve(held, launch("A")), { code: "EEXIST" });

  assert.equal(readLedger(LEDGER).before.startsWith("# "), true);
  ok("the real ledger reads");
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) {
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      cleanup();
      process.exit(1);
    });
  }
  const [mode, extra] = process.argv.slice(2);
  try {
    if (extra !== undefined || !["--preflight", "--selftest"].includes(mode)) {
      console.error("usage: node live-trial.mjs --preflight|--selftest");
      process.exitCode = 2;
    } else if (mode === "--selftest") {
      console.log("live-trial self-test (stand-in codex only):");
      await selftest();
    } else {
      await preflight();
      console.log("preflight: passed");
    }
  } catch (error) {
    if (error instanceof Refusal) console.log(`preflight refused: ${error.message}`);
    else console.error(error);
    process.exitCode = error instanceof Refusal ? 3 : 1;
  } finally {
    cleanup();
  }
}
