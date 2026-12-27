#!/bin/sh
# Passive (default): installed version, help, login status, bundled models, the launch environment, and the
# ledger checks. It sends no model prompt and runs no hc or wt command.
# --live: the live trial. It refuses until step 3 fills it in.
set -eu
case "$#:${1-}" in
  0:) ;;
  1:--live) echo "live mode is not written yet (step 3); nothing was sent" >&2; exit 3 ;;
  *) echo "usage: sh rerun.sh [--live]" >&2; exit 2 ;;
esac
dir=$(cd "$(dirname "$0")" && pwd -P)
repo=$(cd "$dir/../.." && pwd -P)
exec node --input-type=module - "$dir" "$repo" <<'NODE'
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

const [spikeDir, worktreeRoot] = process.argv.slice(2);
const LEDGER = join(spikeDir, "evidence.md");
const MAX_PROMPTS = 8;
const MAX_SESSIONS = 4;
const RUN_MS = 60_000;
const OUTPUT_LIMIT = 8_000_000;
const CODEX_HOME = join(homedir(), ".codex-personal");

// The only inherited names a child may see. No OPENAI_*, CODEX_API_KEY, or token variable is among them.
const ALLOWED = ["HOME", "PATH", "USER", "LOGNAME", "TERM", "TMPDIR", "LANG"];
const environment = (extra = {}) => ({
  ...Object.fromEntries(ALLOWED.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]])),
  CODEX_HOME,
  ...extra,
});

const groups = new Set();
let root;
const stopGroup = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!["ESRCH", "EPERM"].includes(error.code)) throw error;
  }
};
const cleanup = () => {
  for (const pid of groups) stopGroup(pid);
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = undefined;
};
for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanup();
    process.exit(1);
  });
}

/** Runs one program in its own process group, and kills the whole group at its end or at the limit. */
function run(file, args, { env, cwd, ms = RUN_MS }) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { env, cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let done = false;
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
    let last;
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
  });
}

async function must(file, args, options) {
  const result = await run(file, args, options);
  if (result.code !== 0) throw new Error(`${file} ${args[0]} ended with ${result.code}`);
  return result.stdout;
}

// The ledger. A prompt is reserved, and flushed to disk, before it is sent.
const BEGIN = "<!-- ledger:begin -->";
const END = "<!-- ledger:end -->";
const HEADER = ["| n | session | prompt | reserved (UTC) |", "|---|---|---|---|"];
const totals = (rows) =>
  `Totals: ${rows.length} prompts of ${MAX_PROMPTS}, ${new Set(rows.map((r) => r.session)).size} sessions of ${MAX_SESSIONS}.`;

function readLedger(path) {
  const text = fs.readFileSync(path, "utf8");
  const parts = text.split(BEGIN);
  const rest = parts[1]?.split(END);
  if (parts.length !== 2 || rest?.length !== 2) throw new Error("unreadable ledger: markers");
  const lines = rest[0].trim().split("\n");
  if (lines[0] !== HEADER[0] || lines[1] !== HEADER[1]) throw new Error("unreadable ledger: header");
  const total = lines.pop();
  const rows = lines.slice(2).filter(Boolean).map((line, index) => {
    const match = /^\| (\d+) \| ([A-Z]) \| ([a-z0-9 -]+) \| (\d{4}-\d\d-\d\dT[\d:.]+Z) \|$/.exec(line);
    if (!match || Number(match[1]) !== index + 1) throw new Error(`unreadable ledger: row ${index + 1}`);
    return { line, session: match[2] };
  });
  if (total !== totals(rows)) throw new Error("unreadable ledger: totals");
  if (rows.length > MAX_PROMPTS || new Set(rows.map((r) => r.session)).size > MAX_SESSIONS) {
    throw new Error("the ledger is over a cap");
  }
  return { before: parts[0], after: rest[1], rows };
}

/** For step 3: call before each prompt. It throws, and nothing may be sent, on any doubt. */
function reserve(path, session, prompt) {
  const lock = `${path}.lock`;
  // A held or stale lock refuses; a person removes a stale one.
  fs.mkdirSync(lock);
  try {
    const { before, after, rows } = readLedger(path);
    if (!/^[A-Z]$/.test(session) || !/^[a-z0-9 -]+$/.test(prompt)) throw new Error("bad session or prompt label");
    if (rows.length >= MAX_PROMPTS) throw new Error(`refused: prompt ${rows.length + 1} of ${MAX_PROMPTS}`);
    const sessions = new Set(rows.map((r) => r.session));
    if (!sessions.has(session) && sessions.size >= MAX_SESSIONS) throw new Error("refused: one session too many");
    const line = `| ${rows.length + 1} | ${session} | ${prompt} | ${new Date().toISOString()} |`;
    const next = [...rows, { line, session }];
    const table = [...HEADER, ...next.map((r) => r.line), "", totals(next)].join("\n");
    const temporary = `${path}.tmp`;
    const file = fs.openSync(temporary, "w");
    fs.writeFileSync(file, `${before}${BEGIN}\n${table}\n${END}${after}`);
    fs.fsyncSync(file);
    fs.closeSync(file);
    fs.renameSync(temporary, path);
    const folder = fs.openSync(join(path, ".."), "r");
    fs.fsyncSync(folder);
    fs.closeSync(folder);
  } finally {
    fs.rmdirSync(lock);
  }
}

function ledgerChecks() {
  const empty = `${BEGIN}\n${[...HEADER, "", totals([])].join("\n")}\n${END}\n`;
  const copy = (name, text) => {
    const path = join(root, name);
    fs.writeFileSync(path, text);
    return path;
  };
  const refused = (label, action) => {
    try {
      action();
    } catch (error) {
      console.log(`  ${label}: refused (${error.code ?? error.message})`);
      return;
    }
    throw new Error(`${label}: was NOT refused`);
  };
  const full = copy("full.md", empty);
  for (let n = 1; n <= MAX_PROMPTS; n++) reserve(full, "A", `p${n}`);
  refused("ninth prompt", () => reserve(full, "A", "p9"));
  const wide = copy("wide.md", empty);
  for (const session of ["A", "B", "C", "D"]) reserve(wide, session, "one");
  refused("fifth session", () => reserve(wide, "E", "one"));
  refused("missing ledger", () => reserve(join(root, "none.md"), "A", "one"));
  refused("garbled ledger", () => reserve(copy("bad.md", empty.replace("Totals: 0", "Totals: 1")), "A", "one"));
  const held = copy("held.md", empty);
  fs.mkdirSync(`${held}.lock`);
  refused("held lock", () => reserve(held, "A", "one"));
}

/** A short root, because hc's socket path has a length limit. The worktree is plain git: `wt` is not run here. */
async function fixture() {
  root = fs.realpathSync(fs.mkdtempSync("/tmp/cxp-"));
  const [home, state, config, main, worktree] = ["h", "state", "config", "repo", "wt"].map((name) => join(root, name));
  for (const path of [home, state, config, main]) fs.mkdirSync(path);
  const env = environment({
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    CHURN_STATE_DIR: state,
    CHURN_CONFIG_DIR: config,
    HC_SESSION: `cxp${randomBytes(3).toString("hex")}`,
  });
  fs.writeFileSync(join(main, "add.mjs"), "export const add = (a, b) => a + b;\n");
  fs.writeFileSync(
    join(main, "add.test.mjs"),
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { add } from "./add.mjs";\ntest("add", () => assert.equal(add(1, 2), 3));\n',
  );
  fs.writeFileSync(join(main, "AGENTS.md"), "A throwaway fixture.\n");
  const git = (...args) =>
    must("git", ["-C", main, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { env });
  await git("init", "-q", "-b", "main");
  await git("add", ".");
  await git("commit", "-q", "-m", "fixture");
  await git("worktree", "add", "-q", "-b", "work", worktree);
  await must(process.execPath, ["--test", "add.test.mjs"], { env, cwd: worktree });
  return { home, config, main, worktree, env };
}

/** Size and time only: these files are never opened. */
const stamp = (name) => {
  const found = fs.statSync(join(CODEX_HOME, name), { throwIfNoEntry: false });
  return found ? `${found.size}:${found.mtimeMs}` : "absent";
};

const FLAGS = {
  "": { has: ["--model", "--sandbox", "--ask-for-approval", "--cd", "--no-daemon", "--config", "--disable", "--profile"], lacks: ["--ignore-user-config", "--ignore-rules", "--effort", "--session-id"] },
  exec: { has: ["--model", "--effort", "--sandbox", "--cd", "--config", "--disable", "--json", "--output-last-message", "--ignore-user-config", "--ignore-rules", "--output-schema", "--trust", "--ephemeral"], lacks: ["--ask-for-approval", "--session-id"] },
  "exec resume": { has: ["--model", "--effort", "--config", "--disable", "--json", "--output-last-message", "--ignore-user-config", "--ignore-rules", "--last"], lacks: ["--sandbox", "--cd", "--profile", "--session-id"] },
  resume: { has: ["--model", "--sandbox", "--ask-for-approval", "--cd", "--no-daemon", "--last"], lacks: ["--ignore-user-config", "--session-id"] },
  "login status": { has: ["--config"], lacks: [] },
  "debug models": { has: ["--bundled"], lacks: [] },
  "features list": { has: [], lacks: [] },
  "app-server": { has: ["--listen"], lacks: [] },
};

async function main() {
  if (!fs.statSync(CODEX_HOME, { throwIfNoEntry: false })?.isDirectory()) throw new Error("no personal Codex home");
  const codex = (process.env.PATH ?? "")
    .split(delimiter)
    .map((path) => join(path, "codex"))
    .find((path) => fs.existsSync(path));
  if (!codex) throw new Error("no codex on PATH");
  const ledgerHash = () => createHash("sha256").update(fs.readFileSync(LEDGER)).digest("hex");
  const hashBefore = ledgerHash();
  const { rows } = readLedger(LEDGER);
  const stamps = ["config.toml", "auth.json"].map((name) => [name, stamp(name)]);

  const { config, main: fixtureRepo, worktree, env } = await fixture();
  console.log("fixture: repository, worktree, and its test: ok");
  const codexRun = (args, extra = {}) => run(codex, args, { env: { ...env, ...extra }, cwd: worktree });

  console.log(`version: ${(await codexRun(["--version"])).stdout.trim()}`);
  let wrong = 0;
  for (const [command, { has, lacks }] of Object.entries(FLAGS)) {
    const { code, stdout } = await codexRun([...command.split(" ").filter(Boolean), "--help"]);
    const listed = (flag) => new RegExp(`^\\s+(?:-\\w, )?${flag}(?![\\w-])`, "m").test(stdout);
    const missing = has.filter((flag) => !listed(flag));
    const present = lacks.filter(listed);
    wrong += (code === 0 ? 0 : 1) + missing.length + present.length;
    console.log(`help "${command || "(main)"}" rc=${code}; present: ${has.filter(listed).join(" ") || "-"}; absent: ${lacks.filter((f) => !listed(f)).join(" ") || "-"}`);
    if (missing.length || present.length) console.log(`  UNEXPECTED missing: ${missing.join(" ")} present: ${present.join(" ")}`);
  }

  const features = (await codexRun(["features", "list"])).stdout;
  console.log("features (default in the personal home):");
  for (const line of features.split("\n")) {
    if (/^(apps|hooks|plugins|remote_plugin|memories|multi_agent|multi_agent_v2|shell_snapshot|unified_exec|shell_tool|skill_mcp_dependency_install|goals|browser_use|computer_use|image_generation)\s/.test(line)) {
      console.log(`  ${line.replace(/\s+/g, " ")}`);
    }
  }

  // Only a fixed word is printed: an API key login would show part of the key.
  for (const [label, extra] of [["fixture HOME", {}], ["real HOME", { HOME: homedir() }]]) {
    const { code, stdout, stderr } = await codexRun(["login", "status"], extra);
    const text = `${stdout}${stderr}`;
    const word = /Logged in using ChatGPT/.test(text) ? "ChatGPT" : /API key/.test(text) ? "API key" : /Not logged in/.test(text) ? "none" : "other";
    console.log(`login status, ${label}: ${word}, rc=${code}`);
  }

  const models = JSON.parse((await codexRun(["debug", "models", "--bundled"])).stdout).models;
  console.log("models bundled with the binary (not this login's offer):");
  for (const { slug, visibility, supported_reasoning_levels: levels } of models) {
    if (visibility === "list") console.log(`  ${slug}: ${levels.map((level) => level.effort).join(",")}`);
  }

  // The worktree's own launch environment, on a fixture user config.
  const load = (path) => import(pathToFileURL(join(worktreeRoot, path)));
  const { loadUserConfig } = await load("packages/definition/src/index.ts");
  const { launchEnvironment } = await load("packages/agents/src/index.ts");
  for (const dropEnv of [[], ["OPENAI_*", "CODEX_*"]]) {
    fs.writeFileSync(
      join(config, "config.yaml"),
      `accounts:\n  personal:\n    env:\n      CODEX_HOME: ${JSON.stringify(CODEX_HOME)}\n` +
        (dropEnv.length ? `    dropEnv: ${JSON.stringify(dropEnv)}\n` : ""),
    );
    const launched = launchEnvironment(
      await loadUserConfig(config),
      { account: "personal", secrets: [], harness: "codex" },
      { PATH: env.PATH, HOME: env.HOME, OPENAI_API_KEY: "dummy", CODEX_API_KEY: "dummy" },
      { dir: fixtureRepo },
    );
    console.log(
      `launch environment, dropEnv=${JSON.stringify(dropEnv)}: CODEX_HOME=${launched.CODEX_HOME === CODEX_HOME ? "personal" : "other"}` +
        ` CHURN_WORKER=${launched.CHURN_WORKER} OPENAI_API_KEY=${"OPENAI_API_KEY" in launched ? "kept" : "dropped"}` +
        ` CODEX_API_KEY=${"CODEX_API_KEY" in launched ? "kept" : "dropped"}`,
    );
  }

  console.log(`shared background server socket in the personal home: ${fs.existsSync(join(CODEX_HOME, "app-server-control/app-server-control.sock")) ? "present" : "absent"}`);
  console.log("account/rateLimits/read: not run (REPORT.md row 9)");
  console.log("ledger checks on fixture copies:");
  ledgerChecks();
  for (const [name, before] of stamps) console.log(`${name}: ${stamp(name) === before ? "size and time unchanged" : "CHANGED during the run"}`);
  if (ledgerHash() !== hashBefore) throw new Error("the ledger changed");
  console.log(`ledger unchanged; ${totals(rows)}`);
  if (wrong) throw new Error(`${wrong} help expectations failed`);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  cleanup();
}
NODE
