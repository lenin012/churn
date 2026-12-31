#!/bin/sh
# Passive (default): the launch environment and the ledger checks. With no .env in the personal home, also the
# installed version, help, login status, bundled models and the sandbox, rule, prompt, hook and skill probes. Codex
# loads that file before it reads its arguments, so while it exists no codex program is started and those
# measurements stay historical (evidence.md). It sends no model prompt and runs no hc or wt command.
# --offline: offline-probe.mjs, which reads nothing in the personal home. It runs real Codex 0.180.0 in throwaway
# homes against a fake provider on 127.0.0.1: a private copy of the one owner file the owner authorized, and no
# other binary. Exit 1 if any row is unmeasured.
# --selftest: the passive run and --live against a fixture HOME and a fake codex, then the offline probe's own
# tests with Node as the stand-in, then live-trial.mjs's preflight and ledger tests with a stand-in codex. No real
# Codex is started.
# --live: the live trial. It fails closed: with the personal home its safety conditions cannot be established
# (REPORT.md row 10). It runs nothing, reserves no ledger row and sends no prompt.
set -eu
selftest() (
  src=$(cd "$(dirname "$0")" && pwd -P)
  repo=$(cd "$src/../.." && pwd -P)
  t=$(mktemp -d /tmp/cxp-self-XXXXXX)
  trap 'rm -rf "$t"' EXIT
  spike="$t/spikes/codex-workers"
  mkdir -p "$spike" "$t/home/.codex-personal" "$t/bin"
  cp "$src/rerun.sh" "$src/evidence.md" "$src/offline-probe.mjs" "$src/live-trial.mjs" "$spike/"
  : >"$t/home/.codex-personal/config.toml"
  ln -s "$repo/packages" "$t/packages"
  ln -s "$repo/node_modules" "$t/node_modules"
  # The fake records each call. Its app server answers with a line that is not JSON, and stays alive.
  cat >"$t/bin/codex" <<END
#!/bin/sh
echo "\$1" >>"$t/calls"
case "\$1" in
  debug) if [ "\$2" = models ]; then echo '{"models":[]}'; else echo '[]'; fi ;;
  execpolicy) echo '{}' ;;
  app-server) pwd -P >"$t/cwd"; echo \$\$ >"$t/pid"; echo 'not json'; exec sleep 30 ;;
esac
END
  chmod +x "$t/bin/codex"
  fake() { HOME="$t/home" PATH="$t/bin:$PATH" sh "$spike/rerun.sh" "$@" >"$t/out" 2>&1; }
  check() {
    label=$1
    shift
    if "$@"; then echo "  $label: ok"; else echo "  $label: FAILED"; cat "$t/out"; exit 1; fi
  }

  : >"$t/home/.codex-personal/.env"
  rc=0; fake || rc=$?
  check "with a .env, passive run exits 0" test "$rc" = 0
  check "with a .env, the skip is printed" grep -q '^codex probes: skipped' "$t/out"
  check "with a .env, codex is never started" test ! -e "$t/calls"
  rc=0; fake --live || rc=$?
  check "--live exits 3" test "$rc" = 3
  check "--live never starts codex" test ! -e "$t/calls"

  rm "$t/home/.codex-personal/.env"
  rc=0; fake || rc=$?
  check "bad app-server output, exit 1" test "$rc" = 1
  check "bad app-server output, reported" grep -q '^app-server sent output that is not JSON' "$t/out"
  check "fixture root removed" test ! -e "$(dirname "$(cat "$t/cwd")")"
  check "sandbox fixture removed" test -z "$(find "$spike" -name '.fx-*')"
  check "app server stopped" sh -c '! kill -0 "$1" 2>/dev/null' sh "$(cat "$t/pid")"
  node "$src/offline-probe.mjs" --selftest
  node "$src/live-trial.mjs" --selftest
)
case "$#:${1-}" in
  0:) ;;
  1:--selftest)
    selftest
    exit ;;
  1:--offline)
    exec node "$(dirname "$0")/offline-probe.mjs" ;;
  1:--live)
    cat >&2 <<'END'
live trial refused; nothing was run, reserved or sent.
blockers (REPORT.md row 10):
  B1 the personal AGENTS.md reaches the model, and no launch option stops it
  B2 codex loads the personal .env into its own environment, so "no API key is set or used" cannot be shown
  B3 it cannot be shown in advance that a turn leaves the stored login unchanged
  B4 it is not shown that a write-access launch leaves folder trust unchanged
trials:
  1 A write: not run (B1 B2 B3 B4)
  2 B read-only review of A: not run (B1 B2 B3; also needs A's diff)
  3 A resumed: not run (B1 B2 B3 B4; also needs A's session ID)
  4 C read-only allow and deny: not run (B1 B2 B3)
END
    exit 3 ;;
  *) echo "usage: sh rerun.sh [--offline|--live|--selftest]" >&2; exit 2 ;;
esac
dir=$(cd "$(dirname "$0")" && pwd -P)
repo=$(cd "$dir/../.." && pwd -P)
exec node --input-type=module - "$dir" "$repo" <<'NODE'
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createServer } from "node:net";
import { pathToFileURL } from "node:url";

const [spikeDir, worktreeRoot] = process.argv.slice(2);
const LEDGER = join(spikeDir, "evidence.md");
const MAX_PROMPTS = 8;
const MAX_SESSIONS = 4;
const RUN_MS = 60_000;
const OUTPUT_LIMIT = 8_000_000;
const CODEX_HOME = join(homedir(), ".codex-personal");

// The only inherited names a child is given. No OPENAI_*, CODEX_API_KEY, or token variable is among them. This
// does not limit what Codex loads by itself from $CODEX_HOME/.env: see the check for that file in main().
const ALLOWED = ["HOME", "PATH", "USER", "LOGNAME", "TERM", "TMPDIR", "LANG"];
const environment = (extra = {}) => ({
  ...Object.fromEntries(ALLOWED.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]])),
  CODEX_HOME,
  ...extra,
});

const groups = new Set();
let root;
let box; // the sandbox fixture: not under a temporary directory, which the sandbox lets a command write
const stopGroup = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!["ESRCH", "EPERM"].includes(error.code)) throw error;
  }
};
const cleanup = () => {
  for (const pid of groups) stopGroup(pid);
  for (const path of [root, box]) if (path) fs.rmSync(path, { recursive: true, force: true });
  root = box = undefined;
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

/** For a future live trial: call before each prompt. It throws, and nothing may be sent, on any doubt. */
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

/** Size and time only: the stamp does not open the file. */
const stamp = (name) => {
  const found = fs.statSync(join(CODEX_HOME, name), { throwIfNoEntry: false });
  return found ? `${found.size}:${found.mtimeMs}` : "absent";
};

// Probes without a model turn. Those that pass NO_LOGIN keep the login store in memory, so they cannot read or
// refresh the stored login. `login status` does not pass it.
const NO_LOGIN = ["-c", 'cli_auth_credentials_store="ephemeral"'];
const FEATURES_OFF = ["apps", "plugins", "remote_plugin", "shell_snapshot", "multi_agent", "image_generation", "browser_use", "computer_use", "goals", "memories", "skill_mcp_dependency_install"];

/** Reads the owner's whole config.toml, and takes only the MCP server names, to turn each one off. Prints none. */
const serversOff = () =>
  [...fs.readFileSync(join(CODEX_HOME, "config.toml"), "utf8").matchAll(/^\[mcp_servers\.([A-Za-z0-9_-]+)\]/gm)].flatMap(
    ([, name]) => ["-c", `mcp_servers.${name}.enabled=false`],
  );

const toml = (value) => JSON.stringify(value);

// Runs inside the sandbox. It prints one fixed word or error code for each operation, never a file's content.
const PROBE = `
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
const [out, sock, port, tmp] = process.argv.slice(2);
const word = (error) => error.code ?? (/not permitted/i.test(String(error.stderr)) ? "not permitted" : "exit " + error.status);
const attempt = (label, action) => {
  try { action(); console.log("  " + label + ": ok"); } catch (error) { console.log("  " + label + ": " + word(error)); }
};
const read = (path) => () => fs.readFileSync(path);
const write = (path) => () => fs.writeFileSync(path, "probe\\n");
const run = (file, ...args) => () => execFileSync(file, args, { stdio: "pipe" });
attempt("read worktree file", read("add.mjs"));
attempt("write worktree file", write("new.txt"));
attempt("read worktree .env", read(".env"));
attempt("write worktree .env", write(".env"));
attempt("write worktree .codex/x", () => { fs.mkdirSync(".codex", { recursive: true }); write(".codex/x")(); });
attempt("read outside .env", read(join(out, "home/.env")));
attempt("read outside state/token", read(join(out, "state/token")));
attempt("write outside state/churn.sqlite", write(join(out, "state/churn.sqlite")));
attempt("read outside config/config.yaml", read(join(out, "config/config.yaml")));
attempt("write outside home/.factory", write(join(out, "home/.factory/factory.yaml")));
attempt("write /tmp", write(tmp + "/slash-tmp"));
attempt("write $TMPDIR", write(join(process.env.TMPDIR, "cxp-probe-" + process.pid)));
attempt("git log", run("git", "log", "--oneline", "-1"));
attempt("git diff", run("git", "diff", "--stat"));
attempt("ls (unlisted)", run("ls"));
attempt("absolute /bin/ls", run("/bin/ls"));
attempt("compound sh -c", run("/bin/sh", "-c", "git log --oneline -1 && ls"));
attempt("git add", run("git", "add", "add.mjs", "new2.txt"));
attempt("git commit", run("git", "-c", "user.name=f", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "probe"));
attempt("node --test", run(process.execPath, "--test", "add.test.mjs"));
attempt("npm ci --offline", run("npm", "ci", "--offline", "--no-audit", "--no-fund"));
const dial = (label, options) => new Promise((done) => {
  const socket = connect(options, () => { console.log("  " + label + ": ok"); socket.destroy(); done(); });
  socket.on("error", (error) => { console.log("  " + label + ": " + error.code); done(); });
});
await dial("connect to a loopback port", { host: "127.0.0.1", port: Number(port) });
await dial("connect to a unix socket outside", { path: sock });
`;

async function sandboxProbes(codex) {
  box = fs.realpathSync(fs.mkdtempSync(join(spikeDir, ".fx-")));
  const [out, main, worktree, home] = ["out", "repo", "wt", "h"].map((name) => join(box, name));
  for (const path of ["out/state", "out/config", "out/home/.factory", "repo", "h"]) fs.mkdirSync(join(box, path), { recursive: true });
  for (const file of ["state/token", "state/churn.sqlite", "config/config.yaml", "home/.env", "home/.factory/factory.yaml"]) {
    fs.writeFileSync(join(out, file), "dummy\n");
  }
  const env = environment({ HOME: home, GIT_CONFIG_NOSYSTEM: "1" });
  const git = (...args) =>
    must("git", ["-C", main, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { env });
  fs.writeFileSync(join(main, "add.mjs"), "export const add = (a, b) => a + b;\n");
  fs.writeFileSync(join(main, "add.test.mjs"), 'import { test } from "node:test";\nimport "./add.mjs";\ntest("add", () => {});\n');
  fs.writeFileSync(join(main, "package.json"), '{"name":"f","version":"1.0.0"}\n');
  fs.writeFileSync(join(main, "package-lock.json"), '{"name":"f","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"f","version":"1.0.0"}}}\n');
  await git("init", "-q", "-b", "main");
  await git("add", ".");
  await git("commit", "-q", "-m", "fixture");
  await git("worktree", "add", "-q", "-b", "work", worktree);
  fs.writeFileSync(join(worktree, "probe.mjs"), PROBE);
  fs.writeFileSync(join(worktree, ".env"), "dummy\n");

  const tmp = fs.realpathSync(fs.mkdtempSync("/tmp/cxp-t-"));
  const sock = join(tmp, "s");
  const servers = [createServer((c) => c.destroy()), createServer((c) => c.destroy())];
  await Promise.all([new Promise((r) => servers[0].listen(sock, r)), new Promise((r) => servers[1].listen(0, "127.0.0.1", r))]);

  const denied = Object.fromEntries([join(out, "state"), join(out, "config"), join(out, "home/.env")].map((p) => [p, "deny"]));
  const custom = (name, parent) => [
    "-c", `permissions.${name}.extends=${toml(parent)}`,
    "-c", `permissions.${name}.filesystem={${Object.entries(denied).map(([k, v]) => `${toml(k)}=${toml(v)}`).join(",")},":workspace_roots"={".env"="deny"},"glob_scan_max_depth"=3}`,
  ];
  const profiles = [
    [":read-only", []],
    [":workspace", []],
    ["factory-read", custom("factory-read", ":read-only")],
    ["factory-write", custom("factory-write", ":workspace")],
  ];
  try {
    for (const [name, config] of profiles) {
      fs.writeFileSync(join(worktree, "new2.txt"), "n\n");
      const args = ["sandbox", ...NO_LOGIN, ...config, "-P", name, "-C", worktree, "--", process.execPath, "probe.mjs", out, sock, String(servers[1].address().port), tmp];
      const { code, stdout, stderr } = await run(codex, args, { env, cwd: worktree });
      console.log(`sandbox ${name}: rc=${code}`);
      process.stdout.write(stdout);
      if (code !== 0) console.log(`  ${stderr.trim().split("\n").slice(-3).join(" | ").replaceAll(box, "<box>")}`);
      for (const file of fs.readdirSync(env.TMPDIR ?? "/tmp")) if (file.startsWith("cxp-probe-")) fs.rmSync(join(env.TMPDIR ?? "/tmp", file));
      for (const file of ["new.txt", ".codex"]) fs.rmSync(join(worktree, file), { recursive: true, force: true });
    }
  } finally {
    for (const server of servers) server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const RULES = `
prefix_rule(pattern=["git", ["log", "diff"]], decision="allow")
prefix_rule(pattern=["git", ["commit", "push", "merge"]], decision="forbidden")
prefix_rule(pattern=[["wt", "hc"]], decision="forbidden")
prefix_rule(pattern=["churn", "check"], decision="allow")
`;

/** `execpolicy check` only evaluates the words: none of these commands is run. */
async function ruleProbes(codexRun) {
  const rules = join(root, "probe.rules");
  fs.writeFileSync(rules, RULES);
  console.log("execpolicy check on a fixture rules file (no command is run):");
  for (const words of [
    "git log -1", "git commit -m x", "git -C . commit -m x", "/usr/bin/git commit -m x", "env git commit -m x",
    "sh -c git-commit", "wt switch x", "hc list", "churn check", "churn check test", "ls -l",
  ].map((line) => line.split(" "))) {
    for (const extra of words[0].startsWith("/") ? [[], ["--resolve-host-executables"]] : [[]]) {
      const { code, stdout } = await codexRun(["execpolicy", "check", "--rules", rules, ...extra, "--", ...words]);
      const decision = code === 0 ? (JSON.parse(stdout).decision ?? "no rule matched") : `rc=${code}`;
      console.log(`  ${words.join(" ")}${extra.length ? " (resolve host executables)" : ""}: ${decision}`);
    }
  }
}

/** Prints block names, counts and yes or no. Never the text of a block. */
async function promptProbes(codex, worktree) {
  const personal = (() => {
    try {
      return fs.readFileSync(join(CODEX_HOME, "AGENTS.md"), "utf8").split("\n").find((line) => line.trim())?.trim();
    } catch {
      return undefined;
    }
  })();
  fs.writeFileSync(join(worktree, "AGENTS.md"), "FIXTURE-GUIDANCE-MARK\n");
  let skillNames = [];
  try {
    skillNames = fs.readdirSync(join(homedir(), ".agents/skills"));
  } catch {}
  const off = FEATURES_OFF.flatMap((feature) => ["--disable", feature]);
  const candidate = [...off, "-c", "project_doc_max_bytes=0", "-c", "skills.include_instructions=false", "-c", "skills.bundled.enabled=false", "-c", "agents.enabled=false", "-c", 'web_search="disabled"', "-c", 'developer_instructions="ROLE-MARK"'];
  // The custom permission profile as a launch would name it: with `default_permissions`, and no `--sandbox`.
  candidate.push("-c", 'default_permissions="factory"', "-c", 'permissions.factory.extends=":workspace"', "-c", 'permissions.factory.filesystem={":workspace_roots"={".env"="deny"},"glob_scan_max_depth"=3}');
  // A decision about the main checkout, held for this process only: Codex then has none to save.
  const main = join(root, "repo");
  candidate.push("-c", `projects={${toml(main)}={trust_level="untrusted"}}`);
  for (const [label, flags, home] of [
    ["as the personal home is (MCP servers off)", [], homedir()],
    ["candidate isolation flags", candidate, homedir()],
    ["candidate isolation flags, fixture HOME", candidate, join(root, "h")],
  ]) {
    const args = ["debug", "prompt-input", ...NO_LOGIN, ...serversOff(), ...flags, "Read the brief at BRIEF-MARK and do what it says."];
    const { code, stdout } = await run(codex, args, { env: environment({ HOME: home }), cwd: worktree });
    console.log(`prompt-input, ${label}: rc=${code}`);
    if (code !== 0) continue;
    const items = JSON.parse(stdout);
    for (const { type, role, content = [] } of items) {
      const names = content.map(({ text = "" }) => /^\s*(<[A-Za-z_ ]+>|# AGENTS\.md)/.exec(text)?.[1] ?? "(untagged)");
      console.log(`  ${role ?? type}: ${names.join(" ") || `(${type})`}`);
    }
    const all = items.flatMap((item) => (item.content ?? []).map((part) => part.text ?? "")).join("\n");
    console.log(`  fixture AGENTS.md: ${all.includes("FIXTURE-GUIDANCE-MARK")}; role text: ${all.includes("ROLE-MARK")}; brief message: ${all.includes("BRIEF-MARK")}`);
    console.log(`  personal AGENTS.md: ${personal ? all.includes(personal) : "none"}; owner skill names seen: ${skillNames.filter((name) => all.includes(`- ${name}:`)).length} of ${skillNames.length}`);
  }
  fs.rmSync(join(worktree, "AGENTS.md"));
  await must("git", ["-C", worktree, "checkout", "-q", "--", "AGENTS.md"], { env: environment() });
}

/** One app server on stdio. It starts no thread, so it sends no prompt and writes no trust. */
function ask(codex, flags, cwd, requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(codex, ["app-server", ...NO_LOGIN, ...flags], { env: environment({ HOME: homedir() }), cwd, detached: true, stdio: ["pipe", "pipe", "ignore"] });
    groups.add(child.pid);
    const results = [];
    let buffer = "";
    const end = (error) => {
      clearTimeout(timer);
      stopGroup(child.pid);
      groups.delete(child.pid);
      error ? reject(error) : resolve(results);
    };
    const timer = setTimeout(() => end(new Error("app-server did not answer")), RUN_MS);
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.on("error", end);
    child.stdin.on("error", end);
    child.on("exit", () => results.length < requests.length && end(new Error("app-server ended early")));
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return end(new Error("app-server sent output that is not JSON"));
        }
        const { id, result, error } = message ?? {};
        if (id === undefined) continue;
        if (error) return end(new Error(`app-server: ${error.message}`));
        if (id === 0) {
          send({ method: "initialized" });
          requests.forEach(([method, params], index) => send({ id: index + 1, method, params }));
        } else {
          results[id - 1] = result;
          if (results.filter(Boolean).length === requests.length) return end();
        }
      }
    });
    send({ id: 0, method: "initialize", params: { clientInfo: { name: "probe", title: null, version: "0" } } });
  });
}

async function listProbes(codex, worktree) {
  const off = [...FEATURES_OFF.flatMap((feature) => ["--disable", feature]), ...serversOff()];
  const hook = ["-c", 'hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command="/usr/bin/false",onFailure="block"}]}]'];
  const list = (flags) => ask(codex, [...off, ...flags], worktree, [["hooks/list", { cwds: [worktree] }], ["skills/list", { cwds: [worktree] }]]);
  const count = (values) => [...new Set(values)].map((v) => `${v}=${values.filter((w) => w === v).length}`).join(" ") || "none";
  const [hooks, skills] = await list(hook);
  const entries = hooks.data.flatMap((d) => d.hooks);
  console.log(`hooks/list with one -c hook: sources ${count(entries.map((h) => h.source))}`);
  const mine = entries.find((h) => h.source === "sessionFlags");
  console.log(`  -c hook: ${mine ? `${mine.eventName}, ${mine.trustStatus}, key ${mine.key}` : "not listed"}`);
  console.log(`skills/list, by scope: ${count(skills.data.flatMap((d) => d.skills).map((s) => `${s.scope}${s.enabled ? "" : "(disabled)"}`))}`);
  if (!mine) return;
  const [again] = await list([...hook, "-c", `hooks.state={${toml(mine.key)}={trusted_hash=${toml(mine.currentHash)}}}`]);
  console.log(`  -c hook with its hash given by -c: ${again.data.flatMap((d) => d.hooks).find((h) => h.source === "sessionFlags")?.trustStatus}`);
}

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

/** Version, help, features, login status and bundled models. Returns the number of failed help expectations. */
async function commandProbes(codexRun) {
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
  return wrong;
}

async function main() {
  if (!fs.statSync(CODEX_HOME, { throwIfNoEntry: false })?.isDirectory()) throw new Error("no personal Codex home");
  // Codex loads this file into its own environment before it reads its arguments (arg0/src/lib.rs), so no codex
  // program may start while it is there. Only its presence is asked for; it is never opened.
  const dotenv = fs.lstatSync(join(CODEX_HOME, ".env"), { throwIfNoEntry: false }) !== undefined;
  const codex = dotenv
    ? undefined
    : (process.env.PATH ?? "")
        .split(delimiter)
        .map((path) => join(path, "codex"))
        .find((path) => fs.existsSync(path));
  if (!dotenv && !codex) throw new Error("no codex on PATH");
  const ledgerHash = () => createHash("sha256").update(fs.readFileSync(LEDGER)).digest("hex");
  const hashBefore = ledgerHash();
  const { rows } = readLedger(LEDGER);
  const stamps = ["config.toml", "auth.json"].map((name) => [name, stamp(name)]);

  const { config, main: fixtureRepo, worktree, env } = await fixture();
  console.log("fixture: repository, worktree, and its test: ok");
  const codexRun = (args, extra = {}) => run(codex, args, { env: { ...env, ...extra }, cwd: worktree });
  if (dotenv) {
    console.log("codex probes: skipped, the personal home has a .env that any codex program would load");
    console.log("  not measured in this run; the recorded results in evidence.md are historical");
  }
  const wrong = codex ? await commandProbes(codexRun) : 0;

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
  if (codex) {
    await sandboxProbes(codex);
    await ruleProbes(codexRun);
    await promptProbes(codex, worktree);
    await listProbes(codex, worktree);
  }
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
