// The offline probe's entry point, hard preflight, launcher and cleanup. No dependencies. This step starts no Codex
// process and sends no prompt: the launcher is exercised only with Node as a stand-in (--selftest).
//   node offline-probe.mjs             preflight, settings table and boundary; the probes are placeholders
//   node offline-probe.mjs --selftest  the launcher's tests
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { basename, delimiter, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const HERE = fs.realpathSync(dirname(SELF));
const OWNER_HOME = userInfo().homedir;
const TAG = "rust-v0.180.0"; // commit cc8ab2ea5654c15673ca3095fee461c88429a0c3
const VERSION = "codex-cli 0.180.0";
const LAUNCH_MS = 60_000;
const PROBE_MS = 15 * 60_000;

// Where 0.180.0 reads configuration that no CODEX_HOME or flag replaces. Only presence is asked for.
// macOS preferences count only when forced (config/src/loader/macos.rs), which these two files do.
const SYSTEM_CONFIG = [
  "/etc/codex",
  "/Library/Managed Preferences/com.openai.codex.plist",
  `/Library/Managed Preferences/${userInfo().username}/com.openai.codex.plist`,
];
// Never acceptable anywhere under a fixture home.
const FORBIDDEN = new Set(["auth.json", ".env", ".credentials.json", "managed_config.toml", "requirements.toml"]);
// Names Codex may create at the top of CODEX_HOME after its first launch. A candidate list: no Codex ran yet.
const GENERATED = /^(sessions|log|tmp|\.tmp|shell_snapshots|skills|memories|history\.jsonl|models_cache\.json|version\.json|installation_id|config\.toml|(state|logs|goals|memories)_\d+\.sqlite(-wal|-shm)?)$/;

// [key, TOML value, purpose, source under codex-rs/ at TAG]. {url} is the loopback fake provider.
const MPI = "model-provider-info/src/lib.rs";
const CT = "config/src/config_toml.rs";
const SETTINGS = [
  ["model_provider", '"offline"', "select the fake provider", `${CT}:186`],
  ["model_providers.offline.name", '"offline"', "a name with no built-in auth", `${MPI}:157`],
  ["model_providers.offline.base_url", '"{url}/v1"', "model requests stay on loopback", `${MPI}:159`],
  ["model_providers.offline.wire_api", '"responses"', "the protocol the fake speaks", `${MPI}:204`],
  ["model_providers.offline.requires_openai_auth", "false", "no login and no credential sent", `${MPI}:234`],
  ["model_providers.offline.supports_websockets", "false", "HTTP only", `${MPI}:237`],
  ["model_providers.offline.request_max_retries", "0", "no request retry (default 4)", `${MPI}:219`],
  ["model_providers.offline.stream_max_retries", "0", "no stream retry (default 5)", `${MPI}:221`],
  ["model_providers.offline.stream_idle_timeout_ms", "10000", "a silent stream ends (default 300000)", `${MPI}:224`],
  ["openai_base_url", '"{url}/v1"', "the built-in provider cannot leave loopback either", `${CT}:454`],
  ["chatgpt_base_url", '"{url}/backend-api"', "account, app and cloud routes go to loopback", `${CT}:436`],
  ["cli_auth_credentials_store", '"ephemeral"', "no login read from a file or keyring", "config/src/types.rs:154"],
  ["mcp_oauth_credentials_store", '"file"', "no keyring for MCP logins", "config/src/types.rs:169"],
  ["check_for_update_on_startup", "false", "no update check", `${CT}:555; tui/src/updates.rs:28`],
  ["web_search", '"disabled"', "no provider-side web search", `${CT}:499`],
  ["analytics.enabled", "false", "no analytics", "config/src/types.rs:268"],
  ["feedback.enabled", "false", "no feedback upload", "config/src/types.rs:276"],
  ["otel.exporter", '"none"', "no log export", "config/src/types.rs:737"],
  ["otel.trace_exporter", '"none"', "no trace export", "config/src/types.rs:740"],
  ["otel.metrics_exporter", '"none"', "no metrics export (default statsig, ab.chatgpt.com)", "config/src/types.rs:744; otel/src/config.rs:12"],
  ...Object.entries({
    apps: 2096, plugins: 2306, remote_plugin: 2446, tool_suggest: 2292, in_app_browser: 2348, browser_use: 2418,
    computer_use: 2439, image_generation: 2474, multi_agent: 1998, goals: 2803, memories: 1745,
    skill_mcp_dependency_install: 2558, shell_snapshot: 1419,
  }).map(([name, line]) => [`features.${name}`, "false", "feature off", `features/src/lib.rs:${line}`]),
];
const DROPPED = [
  "disable_response_storage: no such config field",
  "features.responses_websockets, responses_websockets_v2, remote_models, apps_mcp_path_override, tool_search: stage Removed",
];
const RESIDUAL = [
  "the interactive TUI fetches an announcement from raw.githubusercontent.com unconditionally (tui/src/lib.rs:1299, tui/src/tooltips.rs:188); no setting found that stops the fetch",
  "plugin startup sync (github.com, api.github.com, chatgpt.com) is off only because features.plugins is false (core-plugins/src/manager.rs:3315)",
  "the source holds other fixed hosts (auth.openai.com, chatgpt.com, api.openai.com) for login, remote control and realtime; not traced to a no-login exec run",
  "no traffic was observed: no Codex process ran",
];

export const settingsArgs = (url) => SETTINGS.flatMap(([key, value]) => ["-c", `${key}=${value.replace("{url}", url)}`]);

const exists = (path) => {
  try {
    fs.lstatSync(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
};

// ---- the binary

const magic = (path) => {
  const bytes = Buffer.alloc(4);
  const file = fs.openSync(path, "r");
  fs.readSync(file, bytes, 0, 4, 0);
  fs.closeSync(file);
  const hex = bytes.toString("hex");
  if (hex === "7f454c46") return "ELF";
  return ["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe"].includes(hex) ? "Mach-O" : undefined;
};

/** The native binary an @openai/codex npm launcher would start, found the way codex-cli/bin/codex.js finds it. */
function launcherTarget(script) {
  if (basename(script) !== "codex.js" || basename(dirname(script)) !== "bin") return undefined;
  const manifest = join(dirname(script), "..", "package.json");
  if (!exists(manifest) || JSON.parse(fs.readFileSync(manifest, "utf8")).name !== "@openai/codex") return undefined;
  const arch = { x64: "x86_64", arm64: "aarch64" }[process.arch];
  const triple = { darwin: `${arch}-apple-darwin`, linux: `${arch}-unknown-linux-musl` }[process.platform];
  if (!arch || !triple) return undefined;
  let vendor;
  try {
    const platform = `@openai/codex-${process.platform}-${process.arch}`;
    vendor = join(dirname(createRequire(manifest).resolve(`${platform}/package.json`)), "vendor");
  } catch {
    vendor = join(dirname(script), "..", "vendor");
  }
  const binary = join(vendor, triple, "bin", "codex");
  return exists(binary) ? fs.realpathSync(binary) : undefined;
}

/** The first `codex` on the path. It is read and hashed, never run. A script other than the npm launcher is refused. */
export function resolveCodex(path = process.env.PATH ?? "") {
  const found = path.split(delimiter).filter(Boolean).map((dir) => join(dir, "codex")).find((file) => fs.existsSync(file));
  if (!found) throw new Error("no codex on PATH");
  let file = fs.realpathSync(found);
  // An install inside an owner Codex home is not opened.
  const inOwnerHome = (candidate) => candidate.startsWith(join(OWNER_HOME, ".codex"));
  if (inOwnerHome(file)) throw new Error("codex is installed inside an owner Codex home; not opened");
  if (!magic(file)) file = launcherTarget(file);
  if (file && inOwnerHome(file)) throw new Error("codex is installed inside an owner Codex home; not opened");
  const format = file && magic(file);
  if (!format) throw new Error("codex on PATH is a script or wrapper, not a native binary or the npm launcher");
  return { path: file, name: basename(file), format, sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex") };
}

/** For later steps: call on the output of the fixture's `--version` launch, before any turn. */
export function requireVersion({ code, stdout }) {
  if (code !== 0 || stdout.trim() !== VERSION) throw new Error(`runtime version is not ${VERSION}; no turn`);
}

// ---- processes and cleanup

const fixtures = new Set();

const processTable = () =>
  execFileSync("ps", ["-axo", "pid=,ppid=,lstart="], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } })
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line))
    .filter(Boolean)
    .map(([, pid, ppid, started]) => ({ pid: Number(pid), ppid: Number(ppid), started }));

/** [pid, working directory] of this user's processes. */
function workingDirectories() {
  if (process.platform === "linux") {
    return fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((name) => {
      try {
        return [[Number(name), fs.readlinkSync(`/proc/${name}/cwd`)]];
      } catch {
        return [];
      }
    });
  }
  let out;
  try {
    out = execFileSync("/usr/sbin/lsof", ["-a", "-d", "cwd", "-u", String(process.getuid()), "-Fpn"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    if (typeof error.stdout !== "string" || !error.stdout) throw error;
    out = error.stdout;
  }
  const result = [];
  let pid;
  for (const line of out.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    if (line[0] === "n") result.push([pid, line.slice(1)]);
  }
  return result;
}

/** Records the descendants of the live children, while their parent links still exist. */
function track(fixture) {
  const table = processTable();
  const known = new Set([...fixture.groups, ...fixture.seen.keys()]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const { pid, ppid, started } of table) {
      if (known.has(ppid) && !fixture.seen.has(pid)) {
        fixture.seen.set(pid, started);
        known.add(pid);
        grew = true;
      }
    }
  }
}

const kill = (pid) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (!["ESRCH", "EPERM"].includes(error.code)) throw error;
  }
};

/**
 * Kills the children's groups, then what is verifiably theirs outside those groups: a recorded descendant with the
 * same start time, or a process working inside the fixture. A descendant that left both before it was seen escapes.
 */
function reap(fixture) {
  track(fixture);
  for (const pid of fixture.groups) kill(-pid);
  fixture.groups.clear();
  for (let round = 0; round < 5; round++) {
    const recorded = processTable().filter(({ pid, started }) => fixture.seen.get(pid) === started).map((p) => p.pid);
    const inside = workingDirectories().filter(([, cwd]) => cwd === fixture.root || cwd.startsWith(fixture.root + sep)).map(([pid]) => pid);
    const found = [...new Set([...recorded, ...inside])].filter((pid) => pid !== process.pid);
    if (!found.length) break;
    found.forEach(kill);
  }
  fixture.seen.clear();
}

export function destroy(fixture) {
  if (!fixtures.delete(fixture)) return;
  try {
    reap(fixture);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
}

const destroyAll = () => [...fixtures].forEach(destroy);

function guard() {
  process.on("exit", destroyAll);
  for (const [signal, number] of [["SIGHUP", 1], ["SIGINT", 2], ["SIGTERM", 15]]) {
    process.on(signal, () => process.exit(128 + number));
  }
  setTimeout(() => {
    console.error("the probe's 15 minute limit passed");
    process.exit(1);
  }, PROBE_MS).unref();
}

// ---- the fixture and the launch

/** The child's whole environment. Nothing is inherited, so no key, token or proxy can come with it. */
const fixtureEnv = (f) => ({
  HOME: f.home,
  CODEX_HOME: f.codex,
  TMPDIR: f.tmp,
  PATH: "/usr/bin:/bin",
  LANG: "C",
  TERM: "dumb",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  CHURN_STATE_DIR: f.state,
  CHURN_CONFIG_DIR: f.config,
  HC_SESSION: f.session,
});

export function createFixture() {
  const root = fs.mkdtempSync(join(HERE, ".off-"));
  const fixture = { root, groups: new Set(), seen: new Map(), synthetic: new Set(), launched: false };
  fixtures.add(fixture);
  fs.chmodSync(root, 0o700);
  for (const name of ["home", "codex", "tmp", "state", "config", "repo"]) {
    fixture[name] = join(root, name);
    fs.mkdirSync(fixture[name], { mode: 0o700 });
  }
  fixture.worktree = join(root, "worktree");
  fixture.session = `cxp${randomBytes(3).toString("hex")}`;
  fixture.env = fixtureEnv(fixture);
  const git = (...args) =>
    execFileSync("git", ["-C", fixture.repo, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { env: fixture.env, stdio: "pipe" });
  git("init", "-q", "--template=", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "fixture");
  git("worktree", "add", "-q", "-b", "work", fixture.worktree);
  return fixture;
}

function forbiddenBelow(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).some(
    (entry) => FORBIDDEN.has(entry.name) || (entry.isDirectory() && forbiddenBelow(join(dir, entry.name))),
  );
}

/** Throws unless the fixture is still isolated. `synthetic` names the files a probe wrote at the top of a home. */
export function checkIsolation(fixture, { env = fixture.env, cwd = fixture.worktree, systemConfig = SYSTEM_CONFIG } = {}) {
  const refuse = (why) => {
    throw new Error(`isolation: ${why}`);
  };
  const realDirectory = (path) => fs.lstatSync(path).isDirectory() && fs.realpathSync(path) === path;
  for (const name of ["root", "home", "codex", "tmp", "state", "config", "repo", "worktree"]) {
    if (!realDirectory(fixture[name])) refuse(`${name} is not a real directory`);
  }
  if ((fs.statSync(fixture.root).mode & 0o077) !== 0) refuse("the fixture root is not private");
  if (cwd !== fixture.root && !cwd.startsWith(fixture.root + sep)) refuse("the working directory is outside the fixture");
  if (!realDirectory(cwd)) refuse("the working directory is not a real directory");
  for (const [name, dir] of [["HOME", fixture.home], ["CODEX_HOME", fixture.codex]]) {
    if (forbiddenBelow(dir)) refuse(`${name} holds a login, .env or managed config file`);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!fixture.launched) refuse(`${name} is not empty before the first launch`);
      if (entry.isSymbolicLink()) refuse(`${name} holds a symlink`);
      const known = fixture.synthetic.has(entry.name) || (name === "CODEX_HOME" && GENERATED.test(entry.name));
      if (!known) refuse(`${name} holds an unexpected file`);
    }
  }
  if (systemConfig.some(exists)) refuse("system or managed Codex configuration is present");
  const expected = fixtureEnv(fixture);
  const names = new Set([...Object.keys(env), ...Object.keys(expected)]);
  for (const name of names) if (env[name] !== expected[name]) refuse(`environment differs from the allowlist at ${name}`);
}

/**
 * The only way a child is started. It checks isolation again, gives the child its own process group and at most
 * 60 s, and leaves no verified descendant behind.
 */
export async function launch(fixture, binary, args, { ms = LAUNCH_MS, ...options } = {}) {
  const env = options.env ?? fixture.env;
  const cwd = options.cwd ?? fixture.worktree;
  checkIsolation(fixture, { ...options, env, cwd });
  fixture.launched = true;
  const child = spawn(binary, args, { env, cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  if (child.pid) fixture.groups.add(child.pid);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => stdout.length < 8_000_000 && (stdout += chunk));
  child.stderr?.on("data", (chunk) => stderr.length < 8_000_000 && (stderr += chunk));
  let poll;
  let timer;
  try {
    const code = await new Promise((resolve, reject) => {
      poll = setInterval(() => {
        try {
          track(fixture);
        } catch (error) {
          reject(error);
        }
      }, 100);
      timer = setTimeout(() => resolve("timeout"), Math.min(ms, LAUNCH_MS));
      child.on("error", () => resolve("not started"));
      // `exit`, not `close`: a descendant may hold the pipes open.
      child.on("exit", (status, signal) => setTimeout(() => resolve(status ?? signal), 100));
    });
    return { code, stdout, stderr };
  } finally {
    clearInterval(poll);
    clearTimeout(timer);
    reap(fixture);
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}

/** Fails closed if the sweep that finds detached descendants cannot see processes here. */
function checkSweep() {
  if (!workingDirectories().some(([pid]) => pid === process.pid) || !processTable().some((p) => p.pid === process.pid)) {
    throw new Error("cannot list processes, so detached descendants could not be stopped");
  }
}

// ---- the offline run

function offline() {
  checkSweep();
  const binary = resolveCodex();
  const fixture = createFixture();
  try {
    checkIsolation(fixture);
    console.log("preflight: ok (fixture isolation and process sweep)");
    console.log(`codex binary: ${binary.name}, ${binary.format}, sha256 ${binary.sha256}`);
    console.log(`runtime version: not checked, no Codex process was started (required later: ${VERSION})`);
    console.log("OS network confinement: none; no confinement claim");
    console.log(`settings, verified by name against the ${TAG} source (not run):`);
    for (const [key, value, purpose, source] of SETTINGS) console.log(`  ${key}=${value}  # ${purpose}; ${source}`);
    console.log("dropped candidates:");
    for (const line of DROPPED) console.log(`  ${line}`);
    console.log("residual outbound connections, from source:");
    for (const line of RESIDUAL) console.log(`  ${line}`);
    for (let n = 1; n <= 8; n++) console.log(`probe ${n}: not run`);
  } finally {
    destroy(fixture);
  }
}

// ---- tests, with Node as the stand-in binary

const node = process.execPath;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleeper = "setInterval(() => {}, 1000)";
// Starts a detached grandchild (its own group) and prints both IDs.
const spawner = (stay) => `
  const { spawn } = require("node:child_process");
  const g = spawn(process.execPath, ["-e", ${JSON.stringify(sleeper)}], { detached: true, stdio: "ignore" });
  g.unref();
  process.stdout.write(JSON.stringify([process.pid, g.pid]) + "\\n");
  ${stay ? sleeper : ""}
`;

/** A probe that ends the given way while its stand-in and a detached grandchild are alive. */
async function hold(how) {
  const fixture = createFixture();
  const running = launch(fixture, node, ["-e", `require("node:fs").writeFileSync("pids", "");${spawner(true).replace("process.stdout.write(", 'require("node:fs").writeFileSync("pids", ')}`]);
  const file = join(fixture.worktree, "pids");
  while (!exists(file) || !fs.readFileSync(file, "utf8").endsWith("\n")) await new Promise((r) => setTimeout(r, 50));
  console.log(JSON.stringify({ root: fixture.root, pids: JSON.parse(fs.readFileSync(file, "utf8")) }));
  if (how === "error") throw new Error("held error");
  if (how === "success") process.exit(0);
  await running;
}

async function selftest() {
  const assert = (await import("node:assert/strict")).default;
  const results = [];
  const test = async (name, body) => {
    const fixture = createFixture();
    try {
      await body(fixture);
      results.push(true);
      console.log(`  ${name}: ok`);
    } catch (error) {
      results.push(false);
      console.log(`  ${name}: FAILED ${error.message}`);
    } finally {
      destroy(fixture);
    }
  };
  const refused = (fixture, pattern, options) => assert.rejects(launch(fixture, node, ["-e", ""], options), pattern);

  await test("fixture: private root, empty homes, linked worktree", (f) => {
    assert.equal(fs.statSync(f.root).mode & 0o777, 0o700);
    assert.deepEqual([...fs.readdirSync(f.home), ...fs.readdirSync(f.codex)], []);
    assert.ok(fs.lstatSync(join(f.worktree, ".git")).isFile());
  });
  await test("child gets the allowlist only, despite a key and a proxy in the parent", async (f) => {
    const saved = { ...process.env };
    Object.assign(process.env, { OPENAI_API_KEY: "dummy", HTTPS_PROXY: "http://dummy.invalid" });
    try {
      const { code, stdout } = await launch(f, node, ["-e", "console.log(JSON.stringify(Object.keys(process.env)))"]);
      assert.equal(code, 0);
      // macOS adds this one to every process.
      const names = JSON.parse(stdout).filter((name) => name !== "__CF_USER_TEXT_ENCODING");
      assert.deepEqual(names.sort(), Object.keys(f.env).sort());
    } finally {
      for (const name of ["OPENAI_API_KEY", "HTTPS_PROXY"]) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
  });
  await test("a key or a changed HOME in the launch environment is refused", async (f) => {
    await refused(f, /allowlist at OPENAI_API_KEY/, { env: { ...f.env, OPENAI_API_KEY: "dummy" } });
    await refused(f, /allowlist at HOME/, { env: { ...f.env, HOME: f.tmp } });
  });
  await test("a non-empty home before the first launch is refused", async (f) => {
    fs.writeFileSync(join(f.codex, "config.toml"), "");
    await refused(f, /not empty/);
  });
  await test("after a launch, only synthetic and generated files pass", async (f) => {
    await launch(f, node, ["-e", ""]);
    fs.mkdirSync(join(f.codex, "sessions"));
    f.synthetic.add("AGENTS.md");
    fs.writeFileSync(join(f.home, "AGENTS.md"), "");
    checkIsolation(f);
    fs.writeFileSync(join(f.codex, "surprise"), "");
    await refused(f, /unexpected file/);
  });
  await test("a symlinked home, and a symlink in a home, are refused", async (f) => {
    await launch(f, node, ["-e", ""]);
    fs.symlinkSync(f.tmp, join(f.codex, "sessions"));
    await refused(f, /holds a symlink/);
    fs.rmSync(join(f.codex, "sessions"));
    fs.rmdirSync(f.codex);
    fs.symlinkSync(f.tmp, f.codex);
    await refused(f, /codex is not a real directory/);
  });
  await test("auth.json, .env and nested managed config are refused", async (f) => {
    await launch(f, node, ["-e", ""]);
    for (const [dir, name] of [[f.codex, "auth.json"], [f.home, ".env"], [join(f.codex, "tmp"), "managed_config.toml"]]) {
      fs.mkdirSync(dir, { recursive: true });
      f.synthetic.add(name);
      fs.writeFileSync(join(dir, name), "");
      await refused(f, /login, \.env or managed config/);
      fs.rmSync(join(dir, name));
    }
  });
  await test("present system configuration is refused", (f) => refused(f, /system or managed/, { systemConfig: [f.state] }));
  await test("script wrappers are refused; the npm launcher gives its native binary", (f) => {
    const wrapper = join(f.tmp, "codex");
    fs.writeFileSync(wrapper, "#!/bin/sh\n", { mode: 0o755 });
    assert.throws(() => resolveCodex(f.tmp), /script or wrapper/);
    fs.rmSync(wrapper);
    const pack = join(f.tmp, "node_modules/@openai/codex");
    const triple = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-musl"}`;
    fs.mkdirSync(join(pack, "bin"), { recursive: true });
    fs.mkdirSync(join(pack, "vendor", triple, "bin"), { recursive: true });
    fs.writeFileSync(join(pack, "bin/codex.js"), "#!/usr/bin/env node\n", { mode: 0o755 });
    fs.writeFileSync(join(pack, "vendor", triple, "bin/codex"), Buffer.from("cffaedfe", "hex"));
    fs.symlinkSync(join(pack, "bin/codex.js"), wrapper);
    fs.writeFileSync(join(pack, "package.json"), '{"name":"someone-else"}');
    assert.throws(() => resolveCodex(f.tmp), /script or wrapper/);
    fs.writeFileSync(join(pack, "package.json"), '{"name":"@openai/codex"}');
    assert.equal(resolveCodex(f.tmp).format, "Mach-O");
  });
  await test("a version mismatch stops", async (f) => {
    const other = await launch(f, node, ["-e", "console.log('codex-cli 0.0.0')"]);
    assert.throws(() => requireVersion(other), /no turn/);
    requireVersion(await launch(f, node, ["-e", `console.log(${JSON.stringify(VERSION)})`]));
  });
  for (const [name, stay] of [["success", false], ["timeout", true]]) {
    await test(`${name}: the child and its detached grandchild are stopped`, async (f) => {
      const { code, stdout } = await launch(f, node, ["-e", spawner(stay)], { ms: 1500 });
      assert.equal(code, stay ? "timeout" : 0);
      const pids = JSON.parse(stdout);
      await new Promise((r) => setTimeout(r, 200));
      assert.deepEqual(pids.filter(alive), []);
    });
  }
  for (const how of ["success", "error", "SIGTERM", "SIGINT"]) {
    await test(`probe ending by ${how}: fixture removed, processes stopped`, async () => {
      const child = spawn(node, [SELF, "--hold", how], { stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      const ended = new Promise((r) => child.on("close", r));
      child.stdout.on("data", (chunk) => {
        out += chunk;
        if (how.startsWith("SIG") && out.endsWith("\n")) child.kill(how);
      });
      await ended;
      const { root, pids } = JSON.parse(out);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(exists(root), false);
      assert.deepEqual(pids.filter(alive), []);
    });
  }
  console.log(`offline-probe selftest: ${results.filter(Boolean).length} of ${results.length} passed`);
  if (results.includes(false)) process.exitCode = 1;
}

const [mode, how] = process.argv.slice(2);
try {
  guard();
  if (mode === undefined) offline();
  else if (mode === "--selftest") await selftest();
  else if (mode === "--hold") await hold(how);
  else throw new Error("usage: node offline-probe.mjs [--selftest]");
} catch (error) {
  console.error(error.message.replaceAll(HERE, "<spike>").replaceAll(OWNER_HOME, "~"));
  process.exitCode = 1;
}
