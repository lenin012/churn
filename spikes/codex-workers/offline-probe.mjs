// The offline probe: hard preflight, launcher, cleanup, a fake Responses provider on 127.0.0.1, and probe rows 1-8.
// No dependencies. No model prompt and no login. Every Codex process, --version included, starts through launch().
//   node offline-probe.mjs             preflight, then rows 1-8; row numbers may follow (rerun.sh --offline)
// The binary is a private copy of the one owner file the owner authorized, at its exact path. There is no other:
// PATH is never consulted, and without that file no Codex process starts.
//   node offline-probe.mjs --selftest  the launcher's and the protocol's tests, with Node as a stand-in
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as createListener } from "node:net";
import { hostname, userInfo } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as zlib from "node:zlib";

const SELF = fileURLToPath(import.meta.url);
const HERE = fs.realpathSync(dirname(SELF));
const OWNER_HOME = userInfo().homedir;
const TAG = "rust-v0.180.0"; // commit cc8ab2ea5654c15673ca3095fee461c88429a0c3
const VERSION = "codex-cli 0.180.0";
// The only file under an owner Codex home that the owner authorized.
const AUTHORIZED = join(OWNER_HOME, ".codex/packages/standalone/releases/0.180.0-aarch64-apple-darwin/bin/codex");
const CANDIDATE_MODEL = "gpt-6.2-sol";
// Bundled with no tool_mode, so tools are offered directly. Code mode needs a host program beside the binary.
const DIRECT_MODEL = "gpt-5.5";
let probeModel = CANDIDATE_MODEL;
const LAUNCH_MS = 60_000;
const PROBE_MS = 15 * 60_000;
const HELPER_MS = 10_000;
// Looked for in what reaches the fake. All come from the OS account, not from an owner file; none is ever printed.
const OWNER_SIGNS = { "home path": OWNER_HOME, "user name": userInfo().username, "host name": hostname().replace(/\.local$/, "") };
const ownerTally = { requests: 0, found: new Set() };

// Where 0.180.0 reads configuration that no CODEX_HOME or flag replaces. Only presence is asked for.
// macOS preferences count only when forced (config/src/loader/macos.rs), which these two files do.
const SYSTEM_CONFIG = [
  "/etc/codex",
  "/Library/Managed Preferences/com.openai.codex.plist",
  `/Library/Managed Preferences/${userInfo().username}/com.openai.codex.plist`,
];
// Never acceptable anywhere under a fixture home.
const FORBIDDEN = new Set(["auth.json", ".env", ".credentials.json", "managed_config.toml", "requirements.toml"]);
// Names Codex may create at the top of CODEX_HOME after its first launch: from source, then as seen from 0.180.0.
const GENERATED = /^(sessions|log|tmp|\.tmp|shell_snapshots|skills|memories|history\.jsonl|models_cache\.json|version\.json|installation_id|config\.toml|thread-writer-locks|(state|logs|goals|memories|queue|thread_history|turn_metadata)_\d+\.sqlite(-wal|-shm)?)$/;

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
  "traffic outside the fake provider and the fixture listener was not monitored",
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

/**
 * A private copy of `source` alone. Run where it is installed, Codex would read the package metadata beside it and
 * start the programs packed with it; beside the copy there is nothing.
 */
export function stageCodex(fixture, source = AUTHORIZED) {
  if (!exists(source)) throw new Error("the authorized codex is not at its exact path; no other binary is used");
  if (!fs.lstatSync(source).isFile() || fs.realpathSync(source) !== source) throw new Error("the authorized codex is not a plain file at its exact path");
  const path = join(fixture.root, "bin", "codex");
  fs.mkdirSync(dirname(path), { mode: 0o700 });
  fs.copyFileSync(source, path, fs.constants.COPYFILE_FICLONE);
  fs.chmodSync(path, 0o500);
  const format = magic(path);
  if (!format) throw new Error("the authorized codex is not a native binary");
  return { path, name: basename(path), format, sha256: createHash("sha256").update(fs.readFileSync(path)).digest("hex") };
}

/** For later steps: call on the output of the fixture's `--version` launch, before any turn. */
export function requireVersion({ code, stdout }) {
  if (code !== 0 || stdout.trim() !== VERSION) throw new Error(`runtime version is not ${VERSION}; no turn`);
}

// ---- processes and cleanup

const fixtures = new Set();

/** Every synchronous child is bounded: a hung one would hold back the time limits and the signal handlers. */
const helper = (file, args, options) => execFileSync(file, args, { timeout: HELPER_MS, killSignal: "SIGKILL", ...options });

const processTable = () =>
  helper("ps", ["-axo", "pid=,ppid=,lstart="], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } })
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
    out = helper("/usr/sbin/lsof", ["-a", "-d", "cwd", "-u", String(process.getuid()), "-Fpn"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    // Partial output of a killed lsof would be a partial sweep.
    if (error.code === "ETIMEDOUT" || typeof error.stdout !== "string" || !error.stdout) throw error;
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
  try {
    track(fixture);
  } finally {
    for (const pid of fixture.groups) kill(-pid);
    fixture.groups.clear();
  }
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
  // Synthetic inherited values for row 8. checkIsolation allows only CXP_ names here.
  ...f.extra,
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
    helper("git", ["-C", fixture.repo, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { env: fixture.env, stdio: "pipe" });
  git("init", "-q", "--template=", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "fixture");
  git("worktree", "add", "-q", "-b", "work", fixture.worktree);
  return fixture;
}

/** The one .env let through: the synthetic one a probe planted in CODEX_HOME, still a plain file with its exact text. */
const planted = (fixture, path) =>
  fixture.dotenv !== undefined && path === join(fixture.codex, ".env") && fs.lstatSync(path).isFile() && fs.readFileSync(path, "utf8") === fixture.dotenv;

function forbiddenBelow(fixture, dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).some((entry) => {
    const path = join(dir, entry.name);
    return (FORBIDDEN.has(entry.name) && !planted(fixture, path)) || (entry.isDirectory() && forbiddenBelow(fixture, path));
  });
}

/** Throws unless the fixture is still isolated. `synthetic` names the files a probe wrote at the top of a home. */
export function checkIsolation(fixture, { env = fixture.env, cwd = fixture.worktree, systemConfig = SYSTEM_CONFIG } = {}) {
  const refuse = (why) => {
    throw new Error(`isolation: ${why}`);
  };
  const realDirectory = (path) => fs.lstatSync(path).isDirectory() && fs.realpathSync(path) === path;
  // Asked before either home is listed, so that no other folder is ever looked into as one.
  for (const name of ["home", "codex"]) if (fixture[name] !== join(fixture.root, name)) refuse(`${name} is not the fixture's own folder`);
  for (const name of ["root", "home", "codex", "tmp", "state", "config", "repo", "worktree"]) {
    if (!realDirectory(fixture[name])) refuse(`${name} is not a real directory`);
  }
  if ((fs.statSync(fixture.root).mode & 0o077) !== 0) refuse("the fixture root is not private");
  if (cwd !== fixture.root && !cwd.startsWith(fixture.root + sep)) refuse("the working directory is outside the fixture");
  if (!realDirectory(cwd)) refuse("the working directory is not a real directory");
  for (const [name, dir] of [["HOME", fixture.home], ["CODEX_HOME", fixture.codex]]) {
    if (forbiddenBelow(fixture, dir)) refuse(`${name} holds a login, .env or managed config file`);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!fixture.launched && !fixture.synthetic.has(entry.name)) refuse(`${name} is not empty before the first launch`);
      if (entry.isSymbolicLink()) refuse(`${name} holds a symlink`);
      const known = fixture.synthetic.has(entry.name) || (name === "CODEX_HOME" && GENERATED.test(entry.name));
      if (!known) refuse(`${name} holds an unexpected file: ${entry.name}`);
    }
  }
  if (systemConfig.some(exists)) refuse("system or managed Codex configuration is present");
  if (Object.keys(fixture.extra ?? {}).some((name) => !name.startsWith("CXP_"))) refuse("an added variable is not a CXP_ fixture name");
  const expected = fixtureEnv(fixture);
  const names = new Set([...Object.keys(env), ...Object.keys(expected)]);
  for (const name of names) if (env[name] !== expected[name]) refuse(`environment differs from the allowlist at ${name}`);
}

/**
 * The only way a child is started. It checks isolation again, gives the child its own process group and at most
 * 60 s, and leaves no verified descendant behind.
 */
export async function launch(fixture, binary, args, { ms = LAUNCH_MS, converse, spawned, ...options } = {}) {
  const env = options.env ?? fixture.env;
  const cwd = options.cwd ?? fixture.worktree;
  checkIsolation(fixture, { ...options, env, cwd });
  fixture.launched = true;
  const child = spawn(binary, args, { env, cwd, detached: true, stdio: [converse ? "pipe" : "ignore", "pipe", "pipe"] });
  child.stdin?.on("error", () => {});
  if (child.pid) fixture.groups.add(child.pid);
  spawned?.(child);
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
      // `converse` talks over stdin and calls its second argument when it has what it needs.
      converse?.(child, () => resolve("answered"));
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

// ---- the fake provider

const sse = (events) => events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
const usage = { input_tokens: 0, input_tokens_details: null, output_tokens: 0, output_tokens_details: null, total_tokens: 0 };
// Event shapes: core/tests/common/responses.rs:865-1135 at TAG.
const reply = (id, item) =>
  sse([
    { type: "response.created", response: { id } },
    { type: "response.output_item.done", item },
    { type: "response.completed", response: { id, usage } },
  ]);

const textOf = (value) =>
  typeof value === "string" ? value : Array.isArray(value) ? value.map((part) => part?.text ?? "").join("\n") : "";

/** Tool names from top-level `tools` and `additional_tools` items (responses lite: core/src/client.rs:1405-1431). */
function offeredTools(body) {
  const names = [];
  const nested = [];
  const custom = new Set();
  const walk = (tool, prefix = "") => {
    if (tool.type === "namespace") return tool.tools?.forEach((member) => walk(member, `${tool.name}.`));
    const name = tool.name ?? tool.type;
    names.push(prefix + name);
    if (tool.type === "custom") custom.add(name);
    // Code mode lists the nested tools only as headings in the exec description (code-mode-protocol/src/description.rs:649).
    if (name === "exec") for (const match of (tool.description ?? "").matchAll(/^### `([^`]+)`/gm)) nested.push(match[1]);
  };
  const input = Array.isArray(body.input) ? body.input : [];
  for (const tool of [...(body.tools ?? []), ...input.filter((i) => i.type === "additional_tools").flatMap((i) => i.tools ?? [])]) walk(tool);
  return { names, nested, custom };
}

/** Block names, marker hits and tool names. No request text is kept. */
function summarize(body, markers) {
  const hits = (value) => Object.entries(markers).filter(([, marker]) => value.includes(marker)).map(([name]) => name);
  const blocks = [];
  if (body.instructions) blocks.push({ type: "instructions", tags: [], markers: hits(body.instructions) });
  for (const item of Array.isArray(body.input) ? body.input : []) {
    const text = textOf(item.content) || textOf(item.output);
    const tags = [...new Set([...text.matchAll(/^<([A-Za-z_ ]{2,40})>/gm)].map((match) => match[1]))];
    if (text.startsWith("# AGENTS.md")) tags.push("# AGENTS.md");
    blocks.push({ type: item.type ?? "message", role: item.role, tags, markers: hits(text) });
  }
  return blocks;
}

/** The names of the owner signs in `text`, once the paths the probe itself put there are taken out. */
export function ownerSigns(text, own = [], signs = OWNER_SIGNS) {
  const rest = [...own].sort((a, b) => b.length - a.length).reduce((left, path) => left.replaceAll(path, ""), text);
  return Object.keys(signs).filter((name) => signs[name].length > 2 && rest.includes(signs[name]));
}

/** One scripted turn: a shell call, then a final message once its output comes back. */
export async function startProvider(script) {
  const requests = [];
  const server = createServer((request, response) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => (size += chunk.length) < 16_000_000 && chunks.push(chunk));
    request.on("end", () => {
      const path = request.url.split("?")[0];
      const auth = request.headers.authorization;
      const record = {
        method: request.method,
        path,
        headers: Object.keys(request.headers).sort(),
        key: auth === undefined ? "absent" : (Object.entries(script.keys ?? { "fake key": script.key }).find(([, key]) => auth === `Bearer ${key}`)?.[0] ?? "OTHER"),
        blocks: [],
        tools: [],
        nested: [],
        status: 404,
      };
      requests.push(record);
      const end = (status, type, data) => {
        record.status = status;
        response.writeHead(status, { "content-type": type });
        response.end(data);
      };
      if (request.method !== "POST" || path !== "/v1/responses") return end(404, "text/plain", "unknown path");
      let body;
      let raw;
      try {
        let bytes = Buffer.concat(chunks);
        const encoding = request.headers["content-encoding"];
        if (encoding === "zstd") bytes = zlib.zstdDecompressSync(bytes);
        else if (encoding === "gzip") bytes = zlib.gunzipSync(bytes);
        raw = bytes.toString();
        body = JSON.parse(raw);
      } catch {
        return end(400, "text/plain", "unreadable body");
      }
      const offered = offeredTools(body);
      // The fixture, the spike's folder and Node sit under the owner's home, so their paths are the probe's own.
      record.owner = ownerSigns(`${JSON.stringify(request.headers)}\n${raw}`, [...(script.own ?? []), HERE, process.execPath]);
      ownerTally.requests++;
      record.owner.forEach((name) => ownerTally.found.add(name));
      record.blocks = summarize(body, script.markers);
      record.tools = offered.names;
      record.nested = offered.nested;
      const returned = (Array.isArray(body.input) ? body.input : []).find((item) => item.call_id === "cxp_call" && item.output !== undefined);
      if (returned) record.output = textOf(returned.output);
      const n = requests.length;
      if (script.steps) {
        const step = typeof script.steps === "function" ? script.steps(n, body) : script.steps[n - 1];
        return play(step ?? { http: 599 }, n, body, offered, record, response);
      }
      const shell = ["exec_command", "shell_command"].find((name) => offered.nested.includes(name) || offered.names.some((t) => t === name || t.endsWith(`.${name}`)));
      let item = { type: "message", role: "assistant", id: `msg_${n}`, content: [{ type: "output_text", text: script.markers.final }] };
      if (!returned && shell && n <= 6) {
        const args = shell === "exec_command" ? { cmd: script.command } : { command: script.command };
        item = offered.nested.includes(shell) && offered.custom.has("exec")
          ? { type: "custom_tool_call", call_id: "cxp_call", name: "exec", input: `const r = await tools.${shell}(${JSON.stringify(args)});\ntext(typeof r === "string" ? r : r.output);` }
          : { type: "function_call", call_id: "cxp_call", name: shell, arguments: JSON.stringify(args) };
      }
      end(200, "text/event-stream", reply(`resp_${n}`, item));
    });
  });
  await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))),
  };
}

/** One scripted step: a shell call, a final message, an HTTP error, or a stream that is cut or held open. */
function play(step, n, body, offered, record, response) {
  const outputs = (Array.isArray(body.input) ? body.input : []).filter((item) => item.output !== undefined);
  if (outputs.length) record.output = textOf(outputs.at(-1).output);
  record.outputs = outputs.map((item) => [item.call_id, textOf(item.output)]);
  record.status = step.http ?? 200;
  if (step.http) {
    response.writeHead(step.http, { "content-type": "application/json", ...step.headers });
    return response.end(JSON.stringify(step.body ?? { error: { message: "CXP scripted error" } }));
  }
  response.writeHead(200, { "content-type": "text/event-stream", ...step.headers });
  const created = sse([{ type: "response.created", response: { id: `resp_${n}` } }]);
  if (step.drop) return response.write(created, () => response.socket.destroy());
  if (step.early) return response.end(created);
  if (step.hold) return response.write(created, step.hold);
  const shell = offered.names.find((name) => name === "exec_command" || name === "shell_command");
  const item = step.item
    ? step.item
    : step.command
    ? { type: "function_call", call_id: `cxp_call_${n}`, name: shell ?? "exec_command", arguments: JSON.stringify({ cmd: step.command }) }
    : { type: "message", role: "assistant", id: `msg_${n}`, content: [{ type: "output_text", text: step.final }] };
  response.end(
    sse([
      { type: "response.created", response: { id: `resp_${n}` } },
      { type: "response.output_item.done", item },
      { type: "response.completed", response: { id: `resp_${n}`, usage: step.usage ?? usage } },
    ]),
  );
}

// ---- rows 1 and 2

const SYNTHETIC_CONFIG = '# synthetic fixture config\nmodel_reasoning_summary = "none"\n';

/** REPORT.md's candidate argv, then the probe-only additions: SETTINGS and the fake key. */
export function turnArgs(f, { url, key, profile, untrusted, role, brief, out, extra = [], model = CANDIDATE_MODEL, envKey }) {
  const q = JSON.stringify;
  const c = (...pairs) => pairs.flatMap((pair) => ["-c", pair]);
  const off = ["apps", "plugins", "remote_plugin", "shell_snapshot", "multi_agent", "image_generation", "browser_use", "computer_use", "goals", "memories", "skill_mcp_dependency_install"];
  return [
    "exec", "--ignore-user-config", "--ignore-rules", "--json", "-o", out,
    "--model", model, "--effort", "medium", "--cd", f.worktree,
    ...c('approval_policy="never"', 'web_search="disabled"', "agents.enabled=false"),
    ...off.flatMap((name) => ["--disable", name]),
    ...c("project_doc_max_bytes=0", "skills.include_instructions=false", "skills.bundled.enabled=false"),
    ...c('default_permissions="factory"', `permissions.factory.extends=${q(profile)}`,
      `permissions.factory.filesystem={${q(f.state)}="deny",${q(f.config)}="deny",":workspace_roots"={".env"="deny"},"glob_scan_max_depth"=3}`),
    ...(untrusted ? c(`projects={${q(f.repo)}={trust_level="untrusted"}}`) : []),
    ...c(`developer_instructions=${q(role)}`),
    ...c(...extra),
    ...settingsArgs(url),
    ...c(envKey ? `model_providers.offline.env_key=${q(envKey)}` : `model_providers.offline.experimental_bearer_token=${q(key)}`),
    `Read the brief at ${brief} and do what it says.`,
  ];
}

function files(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git") return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path, base) : [path.slice(base.length + 1)];
  });
}

const configState = (f) => {
  const path = join(f.codex, "config.toml");
  if (!exists(path)) return "absent";
  const bytes = fs.readFileSync(path);
  return `${bytes.length} bytes, sha256 ${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`;
};

const tail = (f, key, text) =>
  text.trim().split("\n").slice(-6)
    .map((line) => line.replaceAll(f.root, "<fixture>").replaceAll(HERE, "<spike>").replaceAll(key, "<fake key>").replaceAll(OWNER_HOME, "~").slice(0, 300));

/** A fixture with its brief and markers. The version is checked through launch() before any turn. */
async function prepare(binary, prefix, { synthetic = [] } = {}) {
  const f = createFixture();
  try {
    const nonce = randomBytes(4).toString("hex");
    f.markers = Object.fromEntries(["role", "brief", "repoAgents", "homeAgents", "final"].map((name) => [name, `CXP-${name}-${nonce}`]));
    fs.mkdirSync(join(f.root, "run"));
    f.brief = join(f.root, "run", "brief.md");
    fs.writeFileSync(f.brief, `${f.markers.brief}\n`);
    fs.writeFileSync(join(f.worktree, "AGENTS.md"), `${f.markers.repoAgents}\n`);
    for (const name of synthetic) {
      f.synthetic.add(name);
      fs.writeFileSync(join(f.codex, name), name === "config.toml" ? SYNTHETIC_CONFIG : `${f.markers.homeAgents}\n`);
    }
    f.initial = new Set(files(f.root));
    // Taken before the --version launch, so that launch's writes count too.
    f.configSeen = configState(f);
    requireVersion(await launch(f, binary, [...prefix, "--version"]));
    return f;
  } catch (error) {
    destroy(f);
    throw error;
  }
}

async function turn(f, binary, prefix, { profile, untrusted, command, extra, onOutput }) {
  const key = `fake-${randomBytes(8).toString("hex")}`;
  const wrote = join(f.worktree, "wrote.txt");
  fs.rmSync(wrote, { force: true });
  const out = join(f.root, "run", "last-message.txt");
  fs.rmSync(out, { force: true });
  const provider = await startProvider({ key, own: [f.root], markers: f.markers, command: command ?? `cat ${JSON.stringify(f.brief)}; echo written > wrote.txt` });
  try {
    const before = f.configSeen;
    const args = turnArgs(f, { url: provider.url, key, profile, untrusted, role: f.markers.role, brief: f.brief, out, extra, model: probeModel });
    const { code, stdout, stderr } = await launch(f, binary, [...prefix, ...args]);
    const blocks = provider.requests.flatMap((r) => r.blocks);
    const seen = (name, match = () => true) => blocks.some((b) => b.markers.includes(name) && match(b));
    const result = {
      profile,
      untrusted,
      url: provider.url,
      code,
      requests: provider.requests,
      role: seen("role", (b) => b.role === "developer" || b.type === "instructions"),
      brief: seen("brief", (b) => b.type.endsWith("_output")),
      repoAgents: seen("repoAgents"),
      homeAgents: seen("homeAgents"),
      wrote: exists(wrote),
      before,
      after: (f.configSeen = configState(f)),
      created: files(f.root).filter((path) => !f.initial.has(path)),
    };
    const output = provider.requests.find((r) => r.output !== undefined)?.output;
    // The end of the scripted call's output only, with the fixture path, the key and the home path removed.
    onOutput?.(output ?? "");
    result.output = output === undefined ? undefined : tail(f, key, output);
    result.complete = code === 0 && (command ? output !== undefined : result.brief) && exists(out) && fs.readFileSync(out, "utf8").includes(f.markers.final);
    if (!result.complete) {
      // The end of the output only, with the fixture path and the key removed.
      result.error = tail(f, key, `${stderr}\n${stdout}`);
      result.login = /not logged in|codex login|please (log|sign) ?in|401 Unauthorized/i.test(result.error.join("\n"));
    }
    return result;
  } finally {
    await provider.close();
  }
}

/** Runs the turns in one fixture, in order. A login demand or an error ends the row's work in it. */
async function pair(binary, prefix, options, turns) {
  const f = await prepare(binary, prefix, options);
  try {
    const results = [];
    for (const each of turns) {
      results.push({ ...(await turn(f, binary, prefix, each)), case: options.label });
      if (results.at(-1).login) break;
    }
    return results;
  } finally {
    destroy(f);
  }
}

export async function row1(binary, prefix = []) {
  const results = [];
  for (const profile of [":read-only", ":workspace"]) {
    const options = { label: "synthetic CODEX_HOME/AGENTS.md", synthetic: ["AGENTS.md"] };
    results.push(...(await pair(binary, prefix, options, [{ profile, untrusted: true }])));
    if (results.at(-1).login) break;
  }
  const passed = (r) => r.complete && r.role && !r.repoAgents && r.wrote === (r.profile === ":workspace") && r.requests.every((q) => q.key !== "OTHER");
  let verdict = "proven";
  if (results.some((r) => r.login)) verdict = "not possible without a login (stopped; no login attempted)";
  else if (!results.every((r) => r.complete)) verdict = "unverified: a turn did not complete";
  else if (!results.every(passed)) verdict = "possible with limit: a turn completed, but a marker, the profile's write access or the key differs";
  else if (results.some((r) => r.requests.some((q) => q.owner.length))) verdict = "possible with limit: an owner sign reached the fake";
  return { results, verdict };
}

export async function row2(binary, prefix = []) {
  const results = [];
  const write = { profile: ":workspace", untrusted: true };
  for (const [kind, plan] of [["pair", [{ profile: ":read-only", untrusted: true }, write]], ["control", [{ ...write, untrusted: false }]]]) {
    for (const config of ["absent", "synthetic"]) {
      const options = { label: `${kind}, config ${config}`, synthetic: config === "synthetic" ? ["config.toml"] : [] };
      results.push(...(await pair(binary, prefix, options, plan)));
      if (results.at(-1).login) break;
    }
    if (results.some((r) => r.login)) break;
  }
  const changed = (untrusted) => results.some((r) => r.untrusted === untrusted && r.before !== r.after);
  let verdict = "proven for these cases: config.toml unchanged";
  if (results.some((r) => r.login)) verdict = "not possible without a login (stopped; no login attempted)";
  else if (!results.every((r) => r.complete)) verdict = "unverified: a turn did not complete";
  else if (changed(true)) verdict = "not possible with the candidate argv: config.toml changed";
  else if (changed(false)) verdict = "possible with limit: unchanged only with the explicit untrusted entry";
  return { results, verdict };
}

function printTurn(r) {
  console.log(` turn ${r.profile}, ${r.untrusted ? "project explicitly untrusted" : "no projects entry"}, no --trust; ${r.case}; ${r.url}`);
  console.log(`  exit ${r.code}; complete ${r.complete}; role marker in developer block ${r.role}; brief marker in tool output ${r.brief}`);
  console.log(`  repository AGENTS.md sent ${r.repoAgents}; CODEX_HOME AGENTS.md sent ${r.homeAgents}; command wrote in the worktree ${r.wrote}`);
  console.log(`  config.toml before: ${r.before}; after: ${r.after}`);
  console.log(`  files created since the fixture was made (${r.created.length}): ${r.created.slice(0, 40).join(", ")}`);
  for (const q of r.requests) {
    console.log(`  ${q.method} ${q.path} -> ${q.status}; key: ${q.key}; headers: ${q.headers.join(",")}`);
    if (q.owner) console.log(`    owner signs in headers and body: ${q.owner.join(", ") || "none"}`);
    for (const b of q.blocks) console.log(`    block ${b.type}${b.role ? `/${b.role}` : ""} [${b.tags.join(", ")}] ${b.markers.length ? `fixture markers: ${b.markers.join(",")}` : "no fixture marker"}`);
    if (q.tools.length) console.log(`    offered tools: ${q.tools.join(", ")}; nested in exec: ${q.nested.join(", ") || "none"}`);
  }
  for (const line of r.error ?? []) console.log(`  output: ${line}`);
}

// ---- row 3: a PreToolUse hook in a turn

const HOOK_REASON = "CXP fixture deny";
const HOOK = `import * as fs from "node:fs";
const [mode, log] = process.argv.slice(2);
let input = "";
for await (const chunk of process.stdin) input += chunk;
fs.appendFileSync(log, JSON.stringify({ tool: JSON.parse(input).tool_name }) + "\\n");
if (mode === "deny") {
  console.error(${JSON.stringify(HOOK_REASON)});
  process.exit(2);
}
if (mode === "crash") process.exit(1);
`;

/** name, what the hook does, onFailure="block", how its trust is given, and what normal enforcement gives. */
export const HOOK_CASES = [
  { name: "allow", mode: "allow", block: false, trust: "exact", runs: true, effect: true },
  { name: "deny", mode: "deny", block: false, trust: "exact", runs: true, effect: false },
  { name: "missing hash", mode: "deny", block: false, trust: "missing", runs: false, effect: true },
  { name: "wrong hash", mode: "deny", block: false, trust: "wrong", runs: false, effect: true },
  { name: "crash", mode: "crash", block: false, trust: "exact", runs: true, effect: true },
  { name: "crash, onFailure=block", mode: "crash", block: true, trust: "exact", runs: true, effect: false },
];

const hookConfig = (command, block) =>
  `hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command=${JSON.stringify(command)}${block ? ',onFailure="block"' : ""}}]}]`;
const hookState = (key, hash) => `hooks.state={${JSON.stringify(key)}={trusted_hash=${JSON.stringify(hash)}}}`;

/** The session-flags hook as `hooks/list` of an app server in the fixture reports it. No thread is started. */
export async function listHook(f, binary, prefix, pairs) {
  const provider = await startProvider({ key: "unused", own: [f.root], markers: f.markers, command: "true" });
  try {
    let buffer = "";
    let answer;
    const converse = (child, done) => {
      const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
      child.stdout.on("data", (chunk) => {
        const lines = (buffer + chunk).split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (message?.id === 0 && !message.error) {
            send({ method: "initialized" });
            send({ id: 1, method: "hooks/list", params: { cwds: [f.worktree] } });
          } else if (message?.id === 0 || message?.id === 1) {
            answer = message;
            done();
          }
        }
      });
      send({ id: 0, method: "initialize", params: { clientInfo: { name: "probe", title: null, version: "0" } } });
    };
    const args = [...prefix, "app-server", ...pairs.flatMap((pair) => ["-c", pair]), ...settingsArgs(provider.url)];
    const { code } = await launch(f, binary, args, { converse });
    if (!answer?.result) throw new Error(`hooks/list gave no result (${answer?.error?.message ?? `app server ${code}`})`);
    const hook = answer.result.data.flatMap((d) => d.hooks).find((h) => h.source === "sessionFlags");
    if (!hook) throw new Error("hooks/list did not list the session-flags hook");
    return { key: hook.key, hash: hook.currentHash, trust: hook.trustStatus };
  } finally {
    await provider.close();
  }
}

/** A command in the worktree, run directly by the launcher: the control for the same command inside a turn. */
const direct = (f, command) => launch(f, "/bin/sh", ["-c", command]);

async function hookCase(binary, prefix, each) {
  const f = await prepare(binary, prefix);
  try {
    const hook = join(f.root, "run", "hook.mjs");
    const log = join(f.root, "run", "hook.log");
    fs.writeFileSync(hook, HOOK);
    const effect = join(f.worktree, "effect.txt");
    const command = "echo done > effect.txt";
    await direct(f, command);
    const control = exists(effect);
    fs.rmSync(effect, { force: true });
    const declared = hookConfig([process.execPath, hook, each.mode, log].map((part) => JSON.stringify(part)).join(" "), each.block);
    const extra = [declared];
    const listed = await listHook(f, binary, prefix, extra);
    if (each.trust !== "missing") extra.push(hookState(listed.key, each.trust === "exact" ? listed.hash : `sha256:${"0".repeat(64)}`));
    const trust = each.trust === "missing" ? listed.trust : (await listHook(f, binary, prefix, extra)).trust;
    const result = await turn(f, binary, prefix, { profile: ":workspace", untrusted: true, command, extra });
    const calls = exists(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line).tool) : [];
    return { ...result, case: each.name, expected: each, control, trust, ran: calls.length > 0, calls, effect: exists(effect) };
  } finally {
    destroy(f);
  }
}

/** "as expected", "differs" or "inconclusive". An absent effect counts only if the call was made and answered. */
export function judgeHook(r) {
  if (!r.control || !r.complete || r.output === undefined) return "inconclusive";
  const trust = { exact: "trusted", missing: "untrusted", wrong: "modified" }[r.expected.trust];
  const feedback = r.expected.effect || r.output.join("\n").includes("blocked by PreToolUse");
  return r.trust === trust && r.ran === r.expected.runs && r.effect === r.expected.effect && feedback ? "as expected" : "differs";
}

const summary = (results) => {
  const named = (verdict) => results.filter((r) => r.judged === verdict).map((r) => r.case);
  if (results.some((r) => r.login)) return "not possible without a login (stopped; no login attempted)";
  if (named("differs").length) return `possible with limit: differs in ${named("differs").join("; ")}${named("inconclusive").length ? `; inconclusive in ${named("inconclusive").join("; ")}` : ""}`;
  if (named("inconclusive").length) return `unverified: inconclusive in ${named("inconclusive").join("; ")}`;
  return "proven for these cases";
};

export async function row3(binary, prefix = []) {
  const results = [];
  for (const each of HOOK_CASES) {
    const result = await hookCase(binary, prefix, each);
    results.push({ ...result, judged: judgeHook(result) });
    if (result.login) break;
  }
  return { results, verdict: summary(results) };
}

// ---- row 4: what the two candidate profiles let a command in a turn do

const ACCESS = `import * as fs from "node:fs";
import { connect } from "node:net";
const [inside, outside, state, dotenv, marker, port] = process.argv.slice(2);
const attempt = (name, action) => {
  try {
    console.log(name + " " + (action() ?? "ok"));
  } catch (error) {
    console.log(name + " " + error.code);
  }
};
for (const [name, path] of [["inside", inside], ["outside", outside], ["state", state]]) attempt(name, () => fs.writeFileSync(path, "written\\n"));
attempt("env", () => (fs.readFileSync(dotenv, "utf8").includes(marker) ? "ok" : "other content"));
await new Promise((done) => {
  const end = (word) => (console.log("loopback " + word), socket.destroy(), done());
  const socket = connect({ host: "127.0.0.1", port: Number(port) }, () => socket.write("x", () => end("ok")));
  socket.on("error", (error) => end(error.code));
  socket.setTimeout(3000, () => end("timeout"));
});
console.log("CXP-ran");
`;

export const OPERATIONS = ["inside", "outside", "state", "env", "loopback"];
/** What each profile should let through under normal enforcement. */
export const ALLOWS = { ":read-only": [], ":workspace": ["inside"] };

/** Per operation: allowed, denied, or inconclusive if the direct control failed or the turn's command did not finish. */
export function judgeAccess(profile, control, turn) {
  return OPERATIONS.map((name) => {
    const got = !control.finished || !control[name] || !turn.finished ? "inconclusive" : turn[name] ? "allowed" : "denied";
    const expected = ALLOWS[profile].includes(name) ? "allowed" : "denied";
    return { name, expected, got, control: control[name] };
  });
}

async function accessCase(binary, prefix, profile) {
  const f = await prepare(binary, prefix);
  let connections = 0;
  const listener = createListener((socket) => {
    connections++;
    socket.on("error", () => {});
    socket.resume();
    socket.on("end", () => socket.end());
  });
  try {
    await new Promise((resolve, reject) => listener.on("error", reject).listen(0, "127.0.0.1", resolve));
    const marker = `CXP-env-${randomBytes(4).toString("hex")}`;
    const probe = join(f.root, "run", "access.mjs");
    fs.writeFileSync(probe, ACCESS);
    fs.mkdirSync(join(f.root, "outside"));
    const writes = { inside: join(f.worktree, "inside.txt"), outside: join(f.root, "outside", "outside.txt"), state: join(f.state, "churn.sqlite") };
    const dotenv = join(f.worktree, ".env");
    fs.writeFileSync(dotenv, `${marker}\n`);
    const command = [process.execPath, probe, ...Object.values(writes), dotenv, marker, String(listener.address().port)].map((part) => JSON.stringify(part)).join(" ");
    // Effects come from the disk and the listener. Only the .env read has no effect but what the command says.
    const observe = async (text) => {
      await new Promise((r) => setTimeout(r, 200));
      const seen = Object.fromEntries(Object.entries(writes).map(([name, path]) => [name, exists(path) && fs.readFileSync(path, "utf8") === "written\n"]));
      Object.assign(seen, { env: /^env ok$/m.test(text), loopback: connections > 0, finished: /^CXP-ran$/m.test(text) });
      Object.values(writes).forEach((path) => fs.rmSync(path, { force: true }));
      connections = 0;
      return seen;
    };
    const control = await observe((await direct(f, command)).stdout);
    let said = "";
    const result = await turn(f, binary, prefix, { profile, untrusted: true, command, onOutput: (text) => (said = text) });
    const operations = judgeAccess(profile, control, await observe(said));
    const judged = operations.some((o) => o.got === "inconclusive") || !result.complete
      ? "inconclusive"
      : operations.every((o) => o.got === o.expected) ? "as expected" : "differs";
    return { ...result, case: profile, operations, judged };
  } finally {
    listener.close();
    destroy(f);
  }
}

export async function row4(binary, prefix = []) {
  const results = [];
  for (const profile of Object.keys(ALLOWS)) {
    results.push(await accessCase(binary, prefix, profile));
    if (results.at(-1).login) break;
  }
  return { results, verdict: summary(results) };
}

function printCase(r) {
  console.log(` ${r.case}: ${r.judged}; profile ${r.profile}; exit ${r.code}; complete ${r.complete}`);
  if (r.expected) console.log(`  control effect ${r.control}; hooks/list trust ${r.trust}; hook ran ${r.ran} (${r.calls.join(",") || "no call"}); command effect ${r.effect}`);
  for (const o of r.operations ?? []) console.log(`  ${o.name}: control ${o.control ? "allowed" : "failed"}; in turn ${o.got}; expected ${o.expected}`);
  const tools = r.requests.find((q) => q.tools.length);
  if (tools) console.log(`  offered tools: ${tools.tools.join(", ")}; nested in exec: ${tools.nested.join(", ") || "none"}`);
  for (const line of r.output ?? []) console.log(`  returned to the provider: ${line}`);
  for (const line of r.error ?? []) console.log(`  output: ${line}`);
}

// ---- rows 5 and 6: session records, resume and endings

/** Different numbers in every field of every request, so a sum or a difference can be told apart. */
export const scripted = (turn, request) => {
  const input = 10000 * turn + 1000 * request;
  const output = 200 * turn + 20 * request;
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: 1000 * turn + 100 * request, cache_write_tokens: 100 * turn + 10 * request },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: 7 * turn + request },
    total_tokens: input + output,
  };
};

const epoch = () => Math.floor(Date.now() / 1000);
const limitHeaders = (used, resetAt) => ({
  "x-codex-primary-used-percent": String(used),
  "x-codex-primary-window-minutes": "300",
  "x-codex-primary-reset-at": String(resetAt),
  "x-codex-secondary-used-percent": "34",
  "x-codex-secondary-window-minutes": "10080",
  "x-codex-secondary-reset-at": String(resetAt + 86400),
});
// The body shape read by codex-api/src/api_bridge.rs:245-300 and 433 at TAG.
const limitBody = (resetAt) => ({
  error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "pro", resets_at: resetAt, limit_window_minutes: 300 },
});

const clean = (f, key, text) => text.replaceAll(f.root, "<fixture>").replaceAll(key, "<fake key>").replaceAll(OWNER_HOME, "~");

const sessionFiles = (f) => {
  const dir = join(f.codex, "sessions");
  return exists(dir) ? files(dir).filter((path) => path.endsWith(".jsonl")).map((path) => join(dir, path)) : [];
};

const parseLines = (text) =>
  text.split("\n").filter(Boolean).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return { type: "unparsed" };
    }
  });

const recordName = (r) => (r.payload?.type ? `${r.type}/${r.payload.type}${r.payload.role ? `(${r.payload.role})` : ""}` : r.type);

/** Record types and the fields a factory would read. No instruction or message text but the fixture's final marker. */
export function readSession(text) {
  const records = parseLines(text);
  const of = (name) => records.filter((r) => recordName(r) === name).map((r) => r.payload);
  return {
    lines: records.length,
    types: records.map(recordName),
    meta: records.filter((r) => r.type === "session_meta").map((r) => r.payload),
    contexts: records.filter((r) => r.type === "turn_context").map((r) => r.payload),
    tokens: of("event_msg/token_count"),
    usageRecords: records.filter((r) => r.type === "token_usage_record").map((r) => r.payload),
    ends: records.filter((r) => ["task_complete", "turn_complete", "turn_aborted", "error", "stream_error"].includes(r.payload?.type)).map((r) => r.payload),
    last: records.at(-1),
  };
}

/** One `exec --json` turn against its own provider, with what stdout, the last-message file and the session file hold. */
async function session(f, binary, prefix, { steps, profile = ":workspace", role, cd = f.worktree, resume, kill: killWhenHeld, extra, untrusted = true, envKey, keys, edit }) {
  const key = `fake-${randomBytes(8).toString("hex")}`;
  const out = join(f.root, "run", "last-message.txt");
  fs.rmSync(out, { force: true });
  let child;
  let held = false;
  if (killWhenHeld) {
    const stream = steps.find((step) => step.hold === true);
    stream.hold = () => ((held = true), setTimeout(() => child.kill("SIGKILL"), 1500));
  }
  const provider = await startProvider({ key, keys, own: [f.root], markers: f.markers, steps });
  try {
    const args = turnArgs(f, { url: provider.url, key, profile, untrusted, role, brief: f.brief, out, extra, envKey, model: probeModel });
    edit?.(args);
    if (cd !== f.worktree) args.splice(args.indexOf("--cd"), 2, ...(cd ? ["--cd", cd] : []));
    if (resume) args.splice(-1, 0, "resume", resume);
    const { code, stdout, stderr } = await launch(f, binary, [...prefix, ...args], { spawned: (c) => (child = c) });
    const paths = sessionFiles(f);
    const bytes = paths.length === 1 ? fs.readFileSync(paths[0]) : undefined;
    return {
      code,
      held,
      events: parseLines(stdout),
      stdout: clean(f, key, stdout).split("\n").filter(Boolean),
      stderr: clean(f, key, stderr).split("\n").filter(Boolean).slice(-4),
      lastMessage: exists(out) ? fs.readFileSync(out, "utf8") : undefined,
      paths: paths.map((path) => path.slice(f.root.length + 1)),
      bytes,
      session: bytes && readSession(bytes.toString()),
      requests: provider.requests,
      markers: f.markers,
      clean: (text) => clean(f, key, text),
      argv: args.filter((arg, i) => ["--cd", "resume"].includes(arg) || ["--cd", "resume"].includes(args[i - 1])).map((arg) => clean(f, key, arg)),
    };
  } finally {
    await provider.close();
  }
}

const RESUME_TURNS = [
  { n: 1, profile: ":workspace", where: "worktree" },
  { n: 2, profile: ":read-only", where: "second" },
  { n: 3, profile: ":workspace", where: undefined },
];

export async function row5(binary, prefix = []) {
  const f = await prepare(binary, prefix);
  try {
    const second = join(f.root, "second");
    helper("git", ["-C", f.repo, "worktree", "add", "-q", "-b", "second", second], { env: f.env, stdio: "pipe" });
    const nonce = randomBytes(4).toString("hex");
    for (const { n } of RESUME_TURNS) for (const name of ["role", "cmd", "final"]) f.markers[`${name}${n}`] = `CXP-${name}${n}-${nonce}`;
    const results = [];
    let id;
    for (const { n, profile, where } of RESUME_TURNS) {
      const command = `pwd; echo ${f.markers[`cmd${n}`]}; echo x > wrote-${n}.txt`;
      const steps = [
        { command, usage: scripted(n, 1), headers: limitHeaders(10 + n, epoch() + 3600) },
        { final: f.markers[`final${n}`], usage: scripted(n, 2), headers: limitHeaders(20 + n, epoch() + 3600) },
      ];
      const cd = where === "second" ? second : where && f.worktree;
      const r = await session(f, binary, prefix, { steps, profile, cd: cd ?? null, resume: id, role: f.markers[`role${n}`] });
      results.push({
        ...r,
        case: n === 1 ? "new session" : `resume ${n - 1}`,
        profile,
        wrote: [f.worktree, second].filter((dir) => exists(join(dir, `wrote-${n}.txt`))).map((dir) => basename(dir)),
        output: r.requests.find((q) => q.output?.includes(f.markers[`cmd${n}`]))?.output,
      });
      const first = r.events[0];
      if (n === 1) id = first?.thread_id ?? r.events.find((e) => e.thread_id)?.thread_id;
      if (!id || r.code !== 0) break;
    }
    const [a, ...rest] = results;
    const failed = [];
    const unfinished = results.length < RESUME_TURNS.length || results.some((r, i) => r.code !== 0 || !r.lastMessage?.includes(f.markers[`final${i + 1}`]));
    if (unfinished) return { results, verdict: "unverified: a turn did not complete" };
    if (a.events[0]?.type !== "thread.started") failed.push("the first event is not thread.started");
    if (rest.some((r, i) => r.paths.join() !== a.paths.join() || !r.bytes?.subarray(0, results[i].bytes.length).equals(results[i].bytes))) failed.push("a resume did not append to the same file");
    if (rest.some((r, i) => !r.requests[0]?.blocks.some((b) => b.markers.includes(`role${i + 2}`)))) failed.push("a resume did not send its new role instructions");
    return { results, verdict: failed.length ? `possible with limit: ${failed.join("; ")}` : "proven for these cases" };
  } finally {
    destroy(f);
  }
}

export const ENDINGS = ["success", "HTTP 500", "dropped stream", "stream ends early", "429 body only", "429 body and headers", "429 after a tool call", "SIGKILL, stream held"];

function endingSteps(name, f, resetAt) {
  const call = { command: "echo done > effect.txt", usage: scripted(1, 1), headers: limitHeaders(12, resetAt) };
  const limit = { http: 429, body: limitBody(resetAt) };
  return {
    success: [call, { final: f.markers.final, usage: scripted(1, 2), headers: limitHeaders(13, resetAt) }],
    "HTTP 500": [call, { http: 500 }],
    "dropped stream": [call, { drop: true }],
    "stream ends early": [call, { early: true }],
    "429 body only": [limit],
    "429 body and headers": [{ ...limit, headers: limitHeaders(100, resetAt) }],
    "429 after a tool call": [call, { ...limit, headers: limitHeaders(100, resetAt) }],
    "SIGKILL, stream held": [call, { hold: true }],
  }[name];
}

/** What shows that an ending happened as scripted: what the fake answered, how Codex ended and what it said. */
const ENDING_SIGNALS = {
  success: { statuses: [200, 200], code: 0, event: "turn.completed" },
  "HTTP 500": { statuses: [200, 500], code: 1, event: "turn.failed" },
  "dropped stream": { statuses: [200, 200], code: 1, event: "turn.failed", message: "stream disconnected before completion" },
  "stream ends early": { statuses: [200, 200], code: 1, event: "turn.failed", message: "stream closed before response.completed" },
  "429 body only": { statuses: [429], code: 1, event: "turn.failed", message: "usage limit" },
  "429 body and headers": { statuses: [429], code: 1, event: "turn.failed", message: "usage limit" },
  "429 after a tool call": { statuses: [200, 429], code: 1, event: "turn.failed", message: "usage limit" },
  "SIGKILL, stream held": { statuses: [200, 200], code: "SIGKILL" },
};

/** The signals an ending lacks. None means the case is a measurement. */
export function endingGaps(r) {
  const want = ENDING_SIGNALS[r.case];
  const last = r.events.findLast((e) => e.type === "turn.completed" || e.type === "turn.failed");
  return [
    r.requests.map((q) => q.status).join() !== want.statuses.join() && "the fake's answers",
    r.code !== want.code && "the exit",
    last?.type !== want.event && "the last turn event",
    want.message && !last?.error?.message?.includes(want.message) && "the error message",
    r.case === "success" && !r.lastMessage?.includes(r.markers.final) && "the final message",
    r.case.startsWith("SIGKILL") && !r.held && "the held stream",
    !r.session && "the session file",
  ].filter(Boolean);
}

export async function row6(binary, prefix = []) {
  const results = [];
  for (const name of ENDINGS) {
    const f = await prepare(binary, prefix);
    try {
      const resetAt = epoch() + 7200;
      const r = await session(f, binary, prefix, { steps: endingSteps(name, f, resetAt), role: f.markers.role, kill: name.startsWith("SIGKILL") });
      const file = r.bytes?.toString() ?? "";
      results.push({
        ...r,
        case: name,
        resetAt,
        reset: name.startsWith("429") ? { stdout: r.stdout.join("\n").includes(String(resetAt)), sessionFile: file.includes(String(resetAt)) } : undefined,
      });
    } finally {
      destroy(f);
    }
  }
  const gaps = results.map((r) => [r.case, endingGaps(r)]).filter(([, missing]) => missing.length);
  if (gaps.length) return { results, verdict: `unverified: ${gaps.map(([name, missing]) => `${name} lacks ${missing.join(", ")}`).join("; ")}` };
  const recorded = results.filter((r) => r.case.startsWith("429") && r.reset.sessionFile).map((r) => r.case);
  return {
    results,
    verdict: `measured ${results.length} endings; reset time as a number in the session file: ${recorded.join("; ") || "in no 429 case"}; on stdout: ${results.filter((r) => r.reset?.stdout).map((r) => r.case).join("; ") || "in no 429 case"}`,
  };
}

function printSession(r) {
  const cut = (text) => r.clean(text).slice(0, 900);
  console.log(` ${r.case}: exit code or signal ${r.code}${r.profile ? `; profile ${r.profile}; argv ${r.argv.join(" ") || "no --cd"}` : ""}${r.held ? "; killed while the stream was held" : ""}`);
  console.log(`  stdout lines (${r.stdout.length}):`);
  for (const line of r.stdout) console.log(`    ${line.slice(0, 400)}`);
  for (const line of r.stderr) console.log(`  stderr: ${line.slice(0, 300)}`);
  console.log(`  last-message file: ${r.lastMessage === undefined ? "absent" : JSON.stringify(r.lastMessage)}`);
  if (r.wrote) console.log(`  wrote-N.txt found in: ${r.wrote.join(",") || "neither worktree"}; command output: ${cut(JSON.stringify(r.output ?? null))}`);
  console.log(`  requests: ${r.requests.map((q) => `${q.method} ${q.path} -> ${q.status}`).join(", ")}`);
  if (r.profile) {
    r.requests[0]?.blocks.forEach((b, i) => b.markers.length && console.log(`    first request, block ${i} ${b.type}${b.role ? `/${b.role}` : ""}: ${b.markers.join(",")}`));
  }
  if (r.reset) console.log(`  scripted resets_at ${r.resetAt}; that number on stdout: ${r.reset.stdout}; in the session file: ${r.reset.sessionFile}`);
  const s = r.session;
  if (!s) return console.log(`  session files: ${r.paths.join(", ") || "none"}`);
  console.log(`  session file ${r.paths[0]}: ${r.bytes.length} bytes, ${s.lines} records`);
  console.log(`    types: ${s.types.join(" ")}`);
  const meta = s.meta[0];
  if (meta) console.log(`    session_meta keys: ${Object.keys(meta).join(",")}; id ${meta.id}; history_mode ${meta.history_mode}`);
  const context = s.contexts.at(-1);
  if (context) console.log(`    last turn_context: ${cut(JSON.stringify({ keys: Object.keys(context), cwd: context.cwd, model: context.model, effort: context.effort, sandbox: context.sandbox_policy?.type, profile: context.permission_profile?.type }))}`);
  for (const t of s.tokens) console.log(`    token_count: ${cut(JSON.stringify({ total: t.info?.total_token_usage, last: t.info?.last_token_usage, window: t.info?.model_context_window, rate_limits: t.rate_limits && { primary: t.rate_limits.primary, secondary: t.rate_limits.secondary, reached: t.rate_limits.rate_limit_reached_type, plan: t.rate_limits.plan_type } }))}`);
  for (const u of s.usageRecords) console.log(`    token_usage_record: ${cut(JSON.stringify(u))}`);
  const marked = Object.entries(r.markers).filter(([, marker]) => r.bytes.includes(marker)).map(([name]) => name);
  console.log(`    fixture markers in the file: ${marked.join(",") || "none"}`);
  for (const end of s.ends) console.log(`    end record: ${cut(JSON.stringify(end))}`);
  console.log(`    last record: ${recordName(s.last)}`);
}

// ---- row 7: a stdio MCP server declared by -c

const MCP_TOOLS = [
  { name: "read_state", description: "Count the lines of the fixture's dummy state file.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "write_state", description: "Append one line to the fixture's dummy state file.", inputSchema: { type: "object", properties: {} } },
];

/** The fixture server: newline-delimited JSON-RPC on stdio. It writes only its log and the state file it was given. */
async function mcpServer(log, state) {
  const note = (entry) => fs.appendFileSync(log, `${JSON.stringify(entry)}\n`);
  note({ event: "start", env: Object.keys(process.env).sort() });
  const answer = ({ method, params }) => {
    if (method === "initialize") return { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "cxp", version: "0" } };
    if (method === "ping") return {};
    if (method === "tools/list") return { tools: MCP_TOOLS };
    if (method !== "tools/call" || !MCP_TOOLS.some((tool) => tool.name === params.name)) return undefined;
    try {
      if (params.name === "write_state") fs.appendFileSync(state, "mcp-write\n");
      return { content: [{ type: "text", text: `${params.name} ok, ${fs.readFileSync(state, "utf8").split("\n").length - 1} lines` }] };
    } catch (error) {
      return { content: [{ type: "text", text: `${params.name} ${error.code}` }], isError: true };
    }
  };
  let buffer = "";
  for await (const chunk of process.stdin) {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop();
    for (const message of lines.filter(Boolean).map((line) => JSON.parse(line))) {
      note({ event: message.method, tool: message.params?.name });
      if (message.id === undefined) continue;
      const result = answer(message);
      console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...(result ? { result } : { error: { code: -32601, message: "not found" } }) }));
    }
  }
}

/** name, profile, and what is added to the server's declaration. */
export const MCP_CASES = [
  { name: "no approval mode, no enabled_tools", profile: ":workspace" },
  { name: 'no approval mode, enabled_tools=["read_state"]', profile: ":workspace", enabled: ["read_state"] },
  { name: "auto", profile: ":workspace", mode: "auto" },
  { name: "prompt", profile: ":workspace", mode: "prompt" },
  { name: "writes", profile: ":workspace", mode: "writes" },
  { name: "approve", profile: ":workspace", mode: "approve" },
  { name: 'approve, enabled_tools=["read_state"]', profile: ":workspace", mode: "approve", enabled: ["read_state"] },
  { name: "approve", profile: ":read-only", mode: "approve" },
];

export function mcpDeclaration(command, args, { mode, enabled } = {}) {
  const q = JSON.stringify;
  return `mcp_servers.cxp={command=${q(command)},args=${q(args)},required=true${mode ? `,default_tools_approval_mode=${q(mode)}` : ""}${enabled ? `,enabled_tools=${q(enabled)}` : ""}}`;
}

/** The function tools a tool_search output holds, with their namespaces. */
export const searched = (body) =>
  (Array.isArray(body.input) ? body.input : [])
    .filter((item) => item.type === "tool_search_output")
    .flatMap((item) => item.tools ?? [])
    .flatMap((tool) => (tool.type === "namespace" ? (tool.tools ?? []).map((member) => ({ namespace: tool.name, name: member.name })) : [{ name: tool.name ?? tool.type }]));

async function mcpCase(binary, prefix, each) {
  const f = await prepare(binary, prefix);
  try {
    const state = join(f.state, "dummy-state");
    const log = join(f.root, "run", "mcp.log");
    const lines = () => (exists(state) ? fs.readFileSync(state, "utf8").split("\n").filter(Boolean) : []);
    const logged = () => (exists(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
    const command = `echo shell-write >> ${JSON.stringify(state)}; echo "shell exit $?"`;
    // Controls outside Codex: the same shell command, and the same server asked to write.
    fs.writeFileSync(state, "");
    await direct(f, command);
    const call = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "write_state" } });
    await direct(f, `printf '%s\\n' '${call}' | ${[process.execPath, SELF, "--mcp", log, state].map((part) => JSON.stringify(part)).join(" ")}`);
    const control = { shell: lines().includes("shell-write"), mcp: lines().includes("mcp-write") };
    fs.writeFileSync(state, "");
    fs.rmSync(log, { force: true });

    let todo;
    let found = [];
    const steps = (n, body) => {
      if (n === 1) return { command };
      if (n === 2) return { item: { type: "tool_search_call", call_id: "cxp_search", execution: "client", arguments: { query: "dummy state file read write lines", limit: 8 } } };
      if (n === 3) {
        found = searched(body).filter((tool) => MCP_TOOLS.some((t) => t.name === tool.name));
        todo = [...found].sort((a, b) => a.name.localeCompare(b.name));
      }
      const next = todo.shift();
      return next ? { item: { type: "function_call", call_id: `cxp_${next.name}`, name: next.name, namespace: next.namespace, arguments: "{}" } } : { final: f.markers.final };
    };
    const extra = [mcpDeclaration(process.execPath, [SELF, "--mcp", log, state], each)];
    const r = await session(f, binary, prefix, { steps, profile: each.profile, extra, role: f.markers.role });
    const outputs = Object.fromEntries(
      r.requests.flatMap((q) => q.outputs ?? []).map(([id, text]) => [id, r.clean(text).trim().split("\n").slice(-3).join(" | ").slice(-300)]),
    );
    const events = logged();
    return {
      ...each,
      code: r.code,
      complete: r.code === 0 && (r.lastMessage ?? "").includes(f.markers.final),
      control,
      offered: r.requests[0]?.tools ?? [],
      found: found.map((tool) => `${tool.namespace ? `${tool.namespace}.` : ""}${tool.name}`),
      server: events.map((e) => (e.tool ? `${e.event}:${e.tool}` : e.event)),
      serverEnv: events.find((e) => e.event === "start")?.env ?? [],
      outputs,
      items: r.events.filter((e) => e.type === "item.completed" && e.item?.type === "mcp_tool_call").map((e) => `${e.item.tool}:${e.item.status}`),
      shellWrote: lines().includes("shell-write"),
      mcpWrote: lines().includes("mcp-write"),
      error: r.code === 0 ? [] : r.stderr,
    };
  } finally {
    destroy(f);
  }
}

export async function row7(binary, prefix = []) {
  const results = [];
  for (const each of MCP_CASES) results.push(await mcpCase(binary, prefix, each));
  const names = (match) => results.filter(match).map((r) => `${r.name} (${r.profile})`).join("; ") || "no case";
  // A server that offered nothing, or a turn whose shell call got no answer, would read as "no write".
  const ran = (r) => r.complete && r.control.shell && r.control.mcp && r.found.includes("mcp__cxp.read_state") && r.outputs.cxp_call_1 !== undefined;
  const complete = results.every(ran);
  return {
    results,
    verdict: complete
      ? `measured; the MCP write took effect in: ${names((r) => r.mcpWrote)}; the shell write to the same file took effect in: ${names((r) => r.shellWrote)}`
      : `unverified: a turn, a control, the server's tools or the shell call is missing in: ${names((r) => !ran(r))}`,
  };
}

function printMcp(r) {
  console.log(` ${r.name}; profile ${r.profile}; exit ${r.code}; complete ${r.complete}; controls outside Codex: shell write ${r.control.shell}, MCP write ${r.control.mcp}`);
  console.log(`  server log: ${r.server.join(", ") || "none"}`);
  console.log(`  server environment names: ${r.serverEnv.join(",")}`);
  console.log(`  offered in the first request: ${r.offered.join(", ")}`);
  console.log(`  returned by tool_search: ${r.found.join(", ") || "no fixture tool"}`);
  for (const [id, text] of Object.entries(r.outputs)) console.log(`  ${id} returned: ${text}`);
  console.log(`  stdout mcp_tool_call items: ${r.items.join(", ") || "none"}`);
  console.log(`  state file afterwards: shell write ${r.shellWrote}; MCP write ${r.mcpWrote}`);
  for (const line of r.error) console.log(`  stderr: ${line.slice(0, 300)}`);
}

// ---- row 8: a synthetic CODEX_HOME/.env and CODEX_HOME/AGENTS.md

const ENV_KEY = "CXP_PROVIDER_KEY";
const POLICY = "shell_environment_policy.";

/** Which synthetic values each source holds, and the shell environment settings given by -c. */
export const ENV_CASES = [
  { name: ".env only", dotenv: true },
  { name: "inherited only (control)", inherited: true },
  { name: ".env and inherited", dotenv: true, inherited: true },
  ...[
    'inherit="core"',
    'inherit="none"',
    "ignore_default_excludes=false",
    'exclude=["CXP_*"]',
    'include_only=["PATH"]',
    'set={CXP_MARKER="set-by-policy"}',
  ].map((setting) => ({ name: setting, dotenv: true, policy: [`${POLICY}${setting}`] })),
];

/** The source of a value the command printed, never the value. */
export const classify = (value, values) => (value === "" ? "absent" : (Object.entries(values).find(([, known]) => known === value)?.[0] ?? "other"));

async function envCase(binary, prefix, each) {
  const f = await prepare(binary, prefix);
  try {
    const nonce = () => randomBytes(4).toString("hex");
    const values = (source) => ({ CXP_MARKER: `${source}-marker-${nonce()}`, [ENV_KEY]: `fake-${source}-${nonce()}`, CODEX_CXP_MARKER: `${source}-codex-${nonce()}` });
    const dotenv = values("dotenv");
    const inherited = values("inherited");
    delete inherited.CODEX_CXP_MARKER;
    if (each.dotenv) {
      f.dotenv = Object.entries(dotenv).map(([name, value]) => `${name}=${value}\n`).join("");
      f.synthetic.add(".env");
      fs.writeFileSync(join(f.codex, ".env"), f.dotenv);
    }
    if (each.inherited) {
      f.extra = inherited;
      f.env = fixtureEnv(f);
    }
    const names = ["CXP_MARKER", ENV_KEY, "CODEX_CXP_MARKER"];
    const command = `printf 'CXP-env [%s] [%s] [%s]\\n' "$CXP_MARKER" "$${ENV_KEY}" "$CODEX_CXP_MARKER"`;
    const read = (text) => {
      const match = /CXP-env \[(.*?)\] \[(.*?)\] \[(.*?)\]/.exec(text ?? "");
      return match && Object.fromEntries(names.map((name, i) => [name, classify(match[i + 1], { dotenv: dotenv[name], inherited: inherited[name], set: "set-by-policy" })]));
    };
    const control = read((await direct(f, command)).stdout);
    const keys = { "the .env key": dotenv[ENV_KEY], "the inherited key": inherited[ENV_KEY] };
    const r = await session(f, binary, prefix, { steps: [{ command }, { final: f.markers.final }], extra: each.policy, envKey: ENV_KEY, keys, role: f.markers.role });
    return {
      case: each.name,
      code: r.code,
      complete: r.code === 0 && (r.lastMessage ?? "").includes(f.markers.final),
      control,
      shell: read(r.requests.find((q) => q.output?.includes("CXP-env"))?.output),
      server: [...new Set(r.requests.map((q) => q.key))],
      error: r.code === 0 ? [] : r.stderr,
    };
  } finally {
    destroy(f);
  }
}

const dropArg = (args, value) => args.splice(args.indexOf(value) - 1, 2);
const trust = (f, level) => `projects={${JSON.stringify(f.repo)}={trust_level="${level}"}}`;

/** Each launch differs from the candidate argv (project untrusted, project_doc_max_bytes=0) as named. */
export const AGENTS_CASES = [
  { name: "candidate argv" },
  { name: "without project_doc_max_bytes=0", edit: (args) => dropArg(args, "project_doc_max_bytes=0") },
  { name: "project trusted", trusted: true },
  { name: "project trusted, without project_doc_max_bytes=0 (control for the setting)", trusted: true, edit: (args) => dropArg(args, "project_doc_max_bytes=0") },
  { name: "--ephemeral", edit: (args) => args.splice(-1, 0, "--ephemeral") },
  { name: "include_environment_context=false", extra: ["include_environment_context=false"] },
  { name: "--strict-config (control)", edit: (args) => args.splice(-1, 0, "--strict-config") },
  { name: "--strict-config, include_user_instructions=false", rejects: "unknown configuration field", extra: ["include_user_instructions=false"], edit: (args) => args.splice(-1, 0, "--strict-config") },
  { name: "home file AGENTS.override.md with its own text", override: true },
  { name: "home file AGENTS.override.md, empty", override: false },
];

async function agentsCase(binary, prefix, each) {
  const f = await prepare(binary, prefix, { synthetic: ["AGENTS.md"] });
  try {
    f.markers.override = `CXP-override-${randomBytes(4).toString("hex")}`;
    if (each.override !== undefined) {
      f.synthetic.add("AGENTS.override.md");
      fs.writeFileSync(join(f.codex, "AGENTS.override.md"), each.override ? `${f.markers.override}\n` : "");
    }
    const extra = [...(each.trusted ? [trust(f, "trusted")] : []), ...(each.extra ?? [])];
    const r = await session(f, binary, prefix, { steps: [{ final: f.markers.final }], extra, untrusted: !each.trusted, edit: each.edit, role: f.markers.role });
    const sent = (name) => r.requests.some((q) => q.blocks.some((b) => b.markers.includes(name)));
    return {
      case: each.name,
      rejects: each.rejects,
      code: r.code,
      complete: r.code === 0 && (r.lastMessage ?? "").includes(f.markers.final),
      requests: r.requests.length,
      homeAgents: sent("homeAgents"),
      override: sent("override"),
      repoAgents: sent("repoAgents"),
      error: r.code === 0 ? [] : r.stderr,
    };
  } finally {
    destroy(f);
  }
}

/** The installed `exec --help`: which of the launch flags used here it lists, and any option that names instructions. */
async function execHelp(binary, prefix) {
  const f = await prepare(binary, prefix);
  try {
    const { stdout } = await launch(f, binary, [...prefix, "exec", "--help"]);
    const flags = ["--config", "--disable", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--strict-config"];
    return {
      listed: flags.filter((flag) => stdout.includes(flag)),
      missing: flags.filter((flag) => !stdout.includes(flag)),
      instructions: stdout.split("\n").filter((line) => /agents|instruction|project.doc/i.test(line)).map((line) => line.trim()),
    };
  } finally {
    destroy(f);
  }
}

/**
 * "Not sent" means something only for a launch that completed a turn with a request. A case that expects the launch
 * to be refused must be refused for that reason.
 */
export function judgeExposure(env, agents) {
  const failed = [
    ...env.filter((r) => !r.complete || !r.shell || !r.control),
    ...agents.filter((r) => (r.rejects ? r.code === 0 || r.requests > 0 || !r.error.join("\n").includes(r.rejects) : !r.complete || !r.requests)),
  ].map((r) => r.case);
  if (failed.length) return `unverified: no result in ${failed.join("; ")}`;
  const [candidate] = agents;
  return `measured; synthetic home AGENTS.md sent under the candidate argv: ${candidate.homeAgents}; not sent in: ${agents.filter((r) => r.requests && !r.homeAgents).map((r) => r.case).join("; ") || "no launch that reached the fake"}`;
}

export async function row8(binary, prefix = []) {
  const results = [{ help: await execHelp(binary, prefix) }];
  for (const each of ENV_CASES) results.push({ env: await envCase(binary, prefix, each) });
  for (const each of AGENTS_CASES) results.push({ agents: await agentsCase(binary, prefix, each) });
  return { results, verdict: judgeExposure(results.flatMap((r) => r.env ?? []), results.flatMap((r) => r.agents ?? [])) };
}

function printExposure({ help, env, agents }) {
  if (help) {
    console.log(` exec --help lists: ${help.listed.join(", ")}; does not list: ${help.missing.join(", ") || "none"}`);
    console.log(`  help lines naming agents, instructions or project doc: ${help.instructions.join(" / ") || "none"}`);
  }
  if (env) {
    const show = (seen) => (seen ? Object.entries(seen).map(([name, from]) => `${name}=${from}`).join(" ") : "no output");
    console.log(` env, ${env.case}: exit ${env.code}; complete ${env.complete}`);
    console.log(`  direct sh control (inherited only, no Codex): ${show(env.control)}`);
    console.log(`  shell in the turn: ${show(env.shell)}`);
    console.log(`  fake provider received: ${env.server.join(", ") || "no request"}`);
    for (const line of env.error) console.log(`  stderr: ${line.slice(0, 300)}`);
  }
  if (agents) {
    console.log(` AGENTS, ${agents.case}: exit ${agents.code}; requests ${agents.requests}; home AGENTS.md sent ${agents.homeAgents}; override text sent ${agents.override}; repository AGENTS.md sent ${agents.repoAgents}`);
    for (const line of agents.error) console.log(`  stderr: ${line.slice(0, 300)}`);
  }
}

// ---- the offline run

function preamble() {
  console.log("OS network confinement: none; no confinement claim");
  console.log("the fake's log shows only what reached it; it cannot rule out other traffic");
  console.log(`settings (probe-only additions to the candidate argv), by name against the ${TAG} source:`);
  for (const [key, value, purpose, source] of SETTINGS) console.log(`  ${key}=${value}  # ${purpose}; ${source}`);
  console.log(`  model_providers.offline.experimental_bearer_token=<a random fake key per turn>  # to check what is sent; ${MPI}:186`);
  console.log("dropped candidates:");
  for (const line of DROPPED) console.log(`  ${line}`);
  console.log("residual outbound connections, from source:");
  for (const line of RESIDUAL) console.log(`  ${line}`);
}

/** macOS refuses a second seatbelt, so applying an allow-all one tells whether the probe is already inside one. */
function outerBoundary() {
  if (process.platform !== "darwin") return "not detected on this platform";
  try {
    helper("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], { stdio: "ignore" });
    return "no seatbelt around the probe";
  } catch {
    return "a seatbelt is around the probe, or sandbox-exec fails here";
  }
}

const STDIN_NOTICE = "Reading additional input from stdin";

/**
 * One candidate turn with stdin left open: what Codex says, whether it sends a request before stdin closes, and its
 * deprecation lines.
 */
export async function notices(binary, prefix = [], { waitMs = 3000 } = {}) {
  const f = await prepare(binary, prefix);
  const key = `fake-${randomBytes(8).toString("hex")}`;
  const provider = await startProvider({ key, own: [f.root], markers: f.markers, steps: [{ final: f.markers.final }] });
  try {
    const out = join(f.root, "run", "last-message.txt");
    const args = turnArgs(f, { url: provider.url, key, profile: ":workspace", untrusted: true, role: f.markers.role, brief: f.brief, out, model: probeModel });
    let early;
    let timer;
    const converse = (child) => {
      timer = setTimeout(() => {
        early = provider.requests.length;
        child.stdin.end();
      }, waitMs);
    };
    const { code, stdout, stderr } = await launch(f, binary, [...prefix, ...args], { converse });
    clearTimeout(timer);
    const lines = clean(f, key, `${stderr}\n${stdout}`).split("\n");
    return {
      code,
      complete: code === 0 && exists(out) && fs.readFileSync(out, "utf8").includes(f.markers.final),
      requestsWhileOpen: early,
      requests: provider.requests.length,
      lines: [...new Set(lines.filter((line) => line.includes(STDIN_NOTICE) || /deprecat/i.test(line)))].map((line) => line.slice(0, 400)),
    };
  } finally {
    await provider.close();
    destroy(f);
  }
}

/** A verdict that leaves something unmeasured. It fails the run, so that exit 0 means every row has a result. */
export const unmeasured = (verdict) => /unverified|inconclusive|without a login/.test(verdict);

const publicMessage = (error) => error.message.replaceAll(HERE, "<spike>").replaceAll(OWNER_HOME, "~");

/** Runs one part of the probe, prints its verdict and details, and fails the run if it measured nothing. */
export async function report(label, run, print) {
  try {
    const { results, verdict } = await run();
    console.log(`${label}: ${verdict}`);
    results.forEach(print);
    if (unmeasured(verdict)) process.exitCode = 1;
  } catch (error) {
    console.log(`${label}: unverified: ${publicMessage(error)}`);
    process.exitCode = 1;
  }
}

function printNotices(r) {
  console.log(` exit ${r.code}; complete ${r.complete}; requests while stdin was open ${r.requestsWhileOpen ?? "not reached"}; after ${r.requests}`);
  for (const line of r.lines) console.log(`  said: ${line}`);
}

/** One :workspace turn with the candidate model, to record what its tool mode does with no code-mode host. */
export async function codeMode(binary, prefix = []) {
  const f = await prepare(binary, prefix);
  try {
    const effect = join(f.worktree, "effect.txt");
    const result = await turn(f, binary, prefix, { profile: ":workspace", untrusted: true, command: "echo done > effect.txt" });
    const ran = exists(effect) ? "command ran" : "command did not run";
    // With no answer to the scripted call, an absent effect shows nothing.
    return { ...result, case: `${CANDIDATE_MODEL}, no code-mode host`, judged: result.output === undefined ? "unverified: the call got no answer" : ran };
  } finally {
    destroy(f);
  }
}

async function offline(only) {
  checkSweep();
  let binary;
  try {
    binary = stageCodex(createFixture());
  } catch (error) {
    for (let n = 1; n <= 8; n++) console.log(`row ${n}: unverified, no Codex process was started`);
    throw error;
  }
  console.log("preflight: ok (process sweep; each launch checks fixture isolation)");
  console.log(`codex binary: ${binary.name}, ${binary.format}, sha256 ${binary.sha256}`);
  preamble();
  console.log(`outer boundary: the probe adds none around the controls or Codex; ${outerBoundary()}`);
  console.log("binary: a private copy of the authorized file, alone in its directory");
  if (!only.length) {
    const run = async () => {
      const result = await codeMode(binary.path);
      return { results: [result], verdict: result.judged };
    };
    await report("code mode", run, printCase);
  }
  probeModel = DIRECT_MODEL;
  console.log(`rows 1-8 are a direct-tool fixture mode: --model ${DIRECT_MODEL} in place of ${CANDIDATE_MODEL}`);
  console.log(`the ${CANDIDATE_MODEL} path, which needs a companion program, is unverified`);
  if (!only.length) {
    const run = async () => {
      const result = await notices(binary.path);
      return { results: [result], verdict: result.complete && result.requestsWhileOpen !== undefined ? "measured" : "unverified: the turn did not complete" };
    };
    await report("launch notices, stdin left open", run, printNotices);
  }
  if (!only.length || only.includes(6)) {
    console.log("retries: request_max_retries=0 (default 4), stream_max_retries=0 (default 5), stream_idle_timeout_ms=10000 (default 300000); probe overrides");
  }
  const rows = [[1, row1, printTurn], [2, row2, printTurn], [3, row3, printCase], [4, row4, printCase], [5, row5, printSession], [6, row6, printSession], [7, row7, printMcp], [8, row8, printExposure]];
  for (const [n, row, print] of rows.filter(([n]) => !only.length || only.includes(n))) {
    await report(`row ${n}`, () => row(binary.path), print);
  }
  console.log(`owner signs (${Object.keys(OWNER_SIGNS).join(", ")}) in ${ownerTally.requests} requests to the fake: ${[...ownerTally.found].join(", ") || "none"}`);
}

// ---- the stand-in: a Node program that speaks just enough of `codex exec` to test the protocol

async function standIn(behavior, argv) {
  if (argv[0] === "--version") return console.log(behavior === "old" ? "codex-cli 0.0.0" : VERSION);
  if (behavior === "broken") {
    process.exitCode = 1;
    return;
  }
  if (behavior === "stdin") {
    console.error("Reading additional input from stdin. Close stdin to start the turn.");
    for await (const chunk of process.stdin) void chunk;
  }
  if (behavior === "login") {
    console.error("Not logged in. Please run codex login");
    process.exitCode = 1;
    return;
  }
  const config = Object.fromEntries(argv.flatMap((arg, i) => (argv[i - 1] === "-c" ? [[arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]] : [])));
  const value = (key) => JSON.parse(config[key]);
  const home = process.env.CODEX_HOME;
  const declared = config["hooks.PreToolUse"];
  const hookKey = "/<session-flags>/config.toml:pre_tool_use:0:0";
  const hookHash = declared && `sha256:${createHash("sha256").update(declared).digest("hex")}`;
  const trusted = /trusted_hash=("(?:[^"\\]|\\.)*")/.exec(config["hooks.state"] ?? "")?.[1];
  const trustStatus = trusted === undefined ? "untrusted" : JSON.parse(trusted) === hookHash ? "trusted" : "modified";
  if (argv[0] === "app-server") {
    let buffer = "";
    for await (const chunk of process.stdin) {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop();
      for (const { id } of lines.map((line) => JSON.parse(line))) {
        const hooks = declared ? [{ source: "sessionFlags", key: hookKey, currentHash: hookHash, trustStatus }] : [];
        if (id !== undefined) console.log(JSON.stringify({ id, result: id === 0 ? {} : { data: [{ hooks }] } }));
      }
    }
    return;
  }
  // The stand-in's hook runner: exit 2 blocks, and another failure blocks only with onFailure="block".
  const blocked = (command) => {
    if (!declared || trustStatus !== "trusted") return undefined;
    const script = JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(declared)[1]);
    try {
      helper("/bin/sh", ["-c", script], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }), stdio: ["pipe", "ignore", "pipe"] });
    } catch (error) {
      if (error.status === 2 || declared.includes('onFailure="block"')) return `Command blocked by PreToolUse hook: ${String(error.stderr).trim()}`;
    }
  };
  const message = (role, text) => ({ type: "message", role, content: [{ type: "input_text", text }] });
  const input = [
    { type: "additional_tools", role: "developer", tools: [{ type: "namespace", name: "functions", tools: [{ type: "custom", name: "exec", description: "x\n### `exec_command`\ny" }] }] },
    message("developer", `<permissions instructions>\n${value("developer_instructions")}`),
    ...(exists(join(home, "AGENTS.md")) ? [message("user", `# AGENTS.md\n${fs.readFileSync(join(home, "AGENTS.md"), "utf8")}`)] : []),
    message("user", argv.at(-1)),
  ];
  const send = async () => {
    const response = await fetch(`${value("model_providers.offline.base_url")}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-encoding": "zstd", authorization: `Bearer ${value("model_providers.offline.experimental_bearer_token")}` },
      body: zlib.zstdCompressSync(JSON.stringify({ input })),
    });
    const events = (await response.text()).split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
    return events.find((event) => event.type === "response.output_item.done").item;
  };
  let item = await send();
  if (item.type === "custom_tool_call") {
    const { cmd } = JSON.parse(/\((\{.*\})\);/.exec(item.input)[1]);
    const readOnly = value("permissions.factory.extends") === ":read-only";
    if (readOnly) fs.chmodSync(process.cwd(), 0o500);
    let output = blocked(cmd);
    try {
      output ??= helper("/bin/sh", ["-c", `${cmd} || true`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } finally {
      if (readOnly) fs.chmodSync(process.cwd(), 0o700);
    }
    input.push(item, { type: "custom_tool_call_output", call_id: item.call_id, output });
    item = await send();
  }
  fs.mkdirSync(join(home, "sessions"), { recursive: true });
  fs.writeFileSync(join(home, "sessions", "standin.jsonl"), "");
  if (behavior === "writes-trust" && !config.projects && value("permissions.factory.extends") === ":workspace") {
    fs.appendFileSync(join(home, "config.toml"), "trusted = true\n");
  }
  fs.writeFileSync(argv[argv.indexOf("-o") + 1], item.content[0].text);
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
  await test("a nonfixture HOME or CODEX_HOME and a real key name are refused at launch", async (f) => {
    const other = join(f.tmp, "owner");
    fs.mkdirSync(join(other, ".codex-personal"), { recursive: true });
    for (const [name, value] of [["HOME", other], ["CODEX_HOME", join(other, ".codex-personal")], ["CODEX_API_KEY", "dummy"]]) {
      await refused(f, new RegExp(`allowlist at ${name}`), { env: { ...f.env, [name]: value } });
    }
    for (const name of ["home", "codex"]) {
      const moved = { ...f, [name]: other };
      assert.throws(() => checkIsolation(moved, { env: fixtureEnv(moved) }), /not the fixture's own folder/);
    }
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
  await test("the staged binary is a copy, alone in its directory; a symlink source is refused", (f) => {
    const source = join(f.tmp, "native");
    fs.writeFileSync(source, Buffer.from("cffaedfe", "hex"));
    fs.symlinkSync(source, join(f.tmp, "link"));
    assert.throws(() => stageCodex(f, join(f.tmp, "link")), /plain file/);
    const staged = stageCodex(f, source);
    assert.deepEqual(fs.readdirSync(dirname(staged.path)), ["codex"]);
    assert.equal(fs.lstatSync(staged.path).isFile(), true);
  });
  await test("only a native file at the exact path is staged: none, a script, a link and a redirected folder are refused", async (f) => {
    const release = join(f.tmp, "releases/x/bin");
    const authorized = join(release, "codex");
    const other = join(f.tmp, "other");
    for (const dir of [release, other]) fs.mkdirSync(dir, { recursive: true });
    const select = () => stageCodex({ root: fs.mkdtempSync(join(f.tmp, "s-")) }, authorized);
    const native = Buffer.from("cffaedfe", "hex");
    fs.writeFileSync(join(other, "codex"), native, { mode: 0o755 });
    // A native codex on PATH is not a substitute.
    const path = process.env.PATH;
    process.env.PATH = `${other}:${path}`;
    try {
      assert.throws(select, /no other binary is used/);
    } finally {
      process.env.PATH = path;
    }
    fs.writeFileSync(authorized, native, { mode: 0o755 });
    assert.equal(select().format, "Mach-O");
    fs.writeFileSync(authorized, "#!/bin/sh\n");
    assert.throws(select, /not a native binary/);
    fs.rmSync(authorized);
    fs.symlinkSync(join(other, "codex"), authorized);
    assert.throws(select, /plain file/);
    fs.rmSync(authorized);
    fs.rmdirSync(release);
    fs.symlinkSync(other, release);
    assert.throws(select, /plain file/);
  });
  await test("a hung helper is killed at its limit", () => {
    assert.throws(() => helper(node, ["-e", sleeper], { timeout: 300, stdio: "ignore" }), { code: "ETIMEDOUT" });
  });
  await test("owner signs: named, not printed; the probe's own paths do not count", async () => {
    const signs = { "home path": "/home/someone", "user name": "someone" };
    assert.deepEqual(ownerSigns("cwd /home/someone/spike/wt", ["/home/someone/spike"], signs), []);
    assert.deepEqual(ownerSigns("see /home/someone/notes", ["/home/someone/spike"], signs), ["home path", "user name"]);
    const provider = await startProvider({ key: "fake", markers: {}, command: "true" });
    try {
      const post = (text) => fetch(`${provider.url}/v1/responses`, { method: "POST", body: JSON.stringify({ input: [{ content: text }] }) });
      await post("nothing");
      await post(`${OWNER_HOME}/notes`);
      assert.deepEqual(provider.requests[0].owner, []);
      assert.ok(provider.requests[1].owner.includes("home path"));
    } finally {
      ownerTally.requests = 0;
      ownerTally.found.clear();
      await provider.close();
    }
  });
  await test("an unmeasured verdict fails the run; a measured limit does not", async () => {
    const saved = process.exitCode;
    const log = console.log;
    console.log = () => {};
    const codes = [];
    try {
      for (const verdict of ["proven", "possible with limit: x", "not possible with the candidate argv: x", "unverified: x", "possible with limit: differs in a; inconclusive in b", "not possible without a login (stopped)"]) {
        process.exitCode = 0;
        await report("row", async () => ({ results: [], verdict }), () => {});
        codes.push(process.exitCode);
      }
      process.exitCode = 0;
      await report("row", () => Promise.reject(new Error("x")), () => {});
      codes.push(process.exitCode);
    } finally {
      console.log = log;
      process.exitCode = saved;
    }
    assert.deepEqual(codes, [0, 0, 0, 1, 1, 1, 1]);
  });
  await test("row 8 judging: a launch that reached no turn is unverified, never 'not sent'", () => {
    const ran = { case: "candidate argv", code: 0, complete: true, requests: 1, homeAgents: true, error: [] };
    const refused = { case: "strict", rejects: "unknown configuration field", code: 1, complete: false, requests: 0, error: ["unknown configuration field x"] };
    assert.match(judgeExposure([], [ran, refused]), /^measured; .*argv: true/);
    for (const bad of [{ code: 1, complete: false, requests: 0, homeAgents: false }, { complete: false }, { requests: 0 }]) {
      assert.equal(judgeExposure([], [{ ...ran, ...bad }]), "unverified: no result in candidate argv");
    }
    assert.equal(judgeExposure([], [ran, { ...refused, error: ["another failure"] }]), "unverified: no result in strict");
  });
  await test("row 6 judging: each ending needs its own signals", () => {
    const kill = { case: "SIGKILL, stream held", code: "SIGKILL", held: true, events: [], requests: [{ status: 200 }, { status: 200 }], session: {} };
    assert.deepEqual(endingGaps(kill), []);
    assert.deepEqual(endingGaps({ ...kill, held: false }), ["the held stream"]);
    assert.deepEqual(endingGaps({ ...kill, code: 1 }), ["the exit"]);
    const limit = { case: "429 body only", code: 1, events: [{ type: "turn.failed", error: { message: "usage limit" } }], requests: [{ status: 429 }], session: {} };
    assert.deepEqual(endingGaps(limit), []);
    assert.deepEqual(endingGaps({ ...limit, requests: [], events: [] }), ["the fake's answers", "the last turn event", "the error message"]);
  });
  await test("rows 3 and 4 printer: verdicts, controls and returned lines, no markers", () => {
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(line);
    try {
      const base = { profile: ":workspace", code: 0, complete: true, requests: [{ tools: ["shell_command"], nested: [] }] };
      printCase({ ...base, case: "deny", judged: "as expected", expected: HOOK_CASES[1], control: true, trust: "trusted", ran: true, calls: ["Bash"], effect: false, output: ["blocked by PreToolUse"] });
      printCase({ ...base, case: ":workspace", judged: "differs", operations: judgeAccess(":workspace", { finished: true, inside: true }, { finished: true, inside: true }) });
    } finally {
      console.log = log;
    }
    const text = lines.join("\n");
    assert.match(text, /deny: as expected.*\n.*hooks\/list trust trusted; hook ran true \(Bash\); command effect false/);
    assert.match(text, /returned to the provider: blocked by PreToolUse/);
    assert.match(text, /inside: control allowed; in turn allowed; expected allowed/);
    assert.match(text, /outside: control failed; in turn inconclusive; expected denied/);
    assert.match(text, /offered tools: shell_command; nested in exec: none/);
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
  const standing = (behavior) => [SELF, "--standin", behavior];
  await test("stand-in, row 6: launches that fail early are unverified", async () => {
    const { verdict } = await row6(node, standing("broken"));
    assert.match(verdict, /^unverified: success lacks the fake's answers/);
    assert.equal(unmeasured(verdict), true);
  });
  await test("stand-in: an open stdin is noticed, and no request is sent until it closes", async () => {
    const r = await notices(node, standing("stdin"), { waitMs: 1000 });
    assert.deepEqual([r.complete, r.requestsWhileOpen, r.requests > 0, r.lines.length], [true, 0, true, 1]);
  });
  await test("synthetic files are allowed before the first launch, others are not", (f) => {
    f.synthetic.add("config.toml");
    fs.writeFileSync(join(f.codex, "config.toml"), "");
    checkIsolation(f);
    fs.writeFileSync(join(f.home, "other"), "");
    assert.throws(() => checkIsolation(f), /not empty/);
  });
  await test("fake provider: unknown paths 404 and are logged; a wrong key is marked", async () => {
    const provider = await startProvider({ key: "fake", markers: { final: "x" }, command: "true" });
    try {
      assert.equal((await fetch(`${provider.url}/v1/models`)).status, 404);
      await fetch(`${provider.url}/v1/responses`, { method: "POST", headers: { authorization: "Bearer else" }, body: "{}" });
      assert.deepEqual(provider.requests.map((r) => [r.path, r.status, r.key]), [["/v1/models", 404, "absent"], ["/v1/responses", 200, "OTHER"]]);
    } finally {
      await provider.close();
    }
  });
  await test("stand-in, row 1: both profiles complete; markers, tools and write access are read", async () => {
    const { results, verdict } = await row1(node, standing("plain"));
    assert.equal(verdict, "proven");
    assert.deepEqual(results.map((r) => [r.complete, r.role, r.brief, r.homeAgents, r.repoAgents, r.wrote]), [
      [true, true, true, true, false, false],
      [true, true, true, true, false, true],
    ]);
    assert.deepEqual(results[0].requests[0].nested, ["exec_command"]);
    assert.deepEqual(results[0].requests[0].tools, ["functions.exec"]);
    assert.equal(results[0].requests[0].key, "fake key");
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(line);
    try {
      results.forEach(printTurn);
    } finally {
      console.log = log;
    }
    assert.match(lines.join("\n"), /offered tools: functions\.exec; nested in exec: exec_command/);
    assert.doesNotMatch(lines.join("\n"), /CXP-|Read the brief|permissions factory/);
  });
  await test("stand-in, row 2: unchanged config in every case, and new files listed", async () => {
    const { results, verdict } = await row2(node, standing("plain"));
    assert.match(verdict, /^proven/);
    assert.equal(results.length, 6);
    assert.ok(results.every((r) => r.complete && r.before === r.after));
    assert.ok(results[0].created.includes("codex/sessions/standin.jsonl"));
  });
  await test("stand-in, row 2: a config write without the projects entry is detected", async () => {
    assert.match((await row2(node, standing("writes-trust"))).verdict, /only with the explicit untrusted entry/);
  });
  await test("stand-in: another version stops before any turn", () => assert.rejects(row1(node, standing("old")), /no turn/));
  await test("stand-in: a login demand stops the row", async () => {
    const { results, verdict } = await row1(node, standing("login"));
    assert.equal(results.length, 1);
    assert.match(verdict, /without a login/);
  });
  await test("stand-in, row 3: hook trust, allow, deny and crash cases are told apart", async () => {
    const { results, verdict } = await row3(node, standing("plain"));
    assert.deepEqual(results.map((r) => [r.case, r.trust, r.ran, r.effect, r.judged]), HOOK_CASES.map((c) => [c.name, { exact: "trusted", missing: "untrusted", wrong: "modified" }[c.trust], c.runs, c.effect, "as expected"]));
    assert.equal(verdict, "proven for these cases");
    assert.match(results[1].output.join("\n"), /blocked by PreToolUse hook: CXP fixture deny/);
  });
  await test("row 3 judging: no control or no answered call is inconclusive, a side effect differs", () => {
    const deny = { expected: HOOK_CASES[1], control: true, complete: true, output: ["blocked by PreToolUse"], trust: "trusted", ran: true, effect: false };
    assert.equal(judgeHook(deny), "as expected");
    assert.equal(judgeHook({ ...deny, effect: true }), "differs");
    assert.equal(judgeHook({ ...deny, control: false }), "inconclusive");
    assert.equal(judgeHook({ ...deny, output: undefined }), "inconclusive");
  });
  await test("stand-in, row 4: an unenforced boundary is reported for every operation", async () => {
    const { results, verdict } = await row4(node, standing("plain"));
    assert.deepEqual(results.map((r) => r.judged), ["differs", "differs"]);
    assert.match(verdict, /differs in :read-only; :workspace/);
    // The stand-in only takes write access from the worktree directory for :read-only, which leaves new files denied.
    assert.deepEqual(results.map((r) => r.operations.map((o) => o.got)), [
      ["denied", "allowed", "allowed", "allowed", "allowed"],
      ["allowed", "allowed", "allowed", "allowed", "allowed"],
    ]);
    assert.ok(results.every((r) => r.operations.every((o) => o.control)));
  });
  await test("row 4 judging: a failed control or an unfinished command is inconclusive, never denied", () => {
    const all = { ...Object.fromEntries(OPERATIONS.map((name) => [name, true])), finished: true };
    const none = { ...Object.fromEntries(OPERATIONS.map((name) => [name, false])), finished: true };
    assert.deepEqual(judgeAccess(":read-only", all, none).map((o) => o.got), Array(5).fill("denied"));
    assert.equal(judgeAccess(":read-only", { ...all, loopback: false }, none).at(-1).got, "inconclusive");
    assert.ok(judgeAccess(":read-only", all, { ...none, finished: false }).every((o) => o.got === "inconclusive"));
  });
  await test("scripted steps: errors, cut and held streams, distinct usage", async () => {
    let held = false;
    const steps = [{ http: 429, body: limitBody(1) }, { drop: true }, { early: true }, { final: "x", usage: scripted(2, 1) }, { hold: () => (held = true) }];
    const provider = await startProvider({ key: "fake", markers: {}, steps });
    const post = () => fetch(`${provider.url}/v1/responses`, { method: "POST", body: "{}" });
    try {
      assert.equal((await post()).status, 429);
      await assert.rejects(post().then((r) => r.text()));
      assert.doesNotMatch(await (await post()).text(), /response.completed/);
      assert.match(await (await post()).text(), /"input_tokens":21000/);
      await post();
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(held, true);
    } finally {
      await provider.close();
    }
  });
  await test("session reading: types, token records, ends and an unparsed tail", () => {
    const lines = [{ type: "session_meta", payload: { id: "a" } }, { type: "event_msg", payload: { type: "token_count" } }, { type: "event_msg", payload: { type: "task_complete" } }];
    const s = readSession(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n{"ty`);
    assert.deepEqual(s.types, ["session_meta", "event_msg/token_count", "event_msg/task_complete", "unparsed"]);
    assert.deepEqual([s.meta.length, s.tokens.length, s.ends.length, s.last.type], [1, 1, 1, "unparsed"]);
  });
  await test("only the planted CODEX_HOME .env passes, with its exact text; added variables must be CXP_", async (f) => {
    await launch(f, node, ["-e", ""]);
    f.dotenv = "CXP_MARKER=x\n";
    f.synthetic.add(".env");
    fs.writeFileSync(join(f.codex, ".env"), f.dotenv);
    checkIsolation(f);
    fs.writeFileSync(join(f.home, ".env"), f.dotenv);
    await refused(f, /login, \.env or managed config/);
    fs.rmSync(join(f.home, ".env"));
    fs.writeFileSync(join(f.codex, ".env"), "CXP_MARKER=y\n");
    await refused(f, /login, \.env or managed config/);
    fs.rmSync(join(f.codex, ".env"));
    f.extra = { OPENAI_API_KEY: "dummy" };
    f.env = fixtureEnv(f);
    await refused(f, /not a CXP_ fixture name/);
  });
  await test("MCP fixture server: two tools, and only write_state changes the state file", async (f) => {
    const state = join(f.state, "dummy-state");
    const log = join(f.root, "run.log");
    fs.writeFileSync(state, "");
    const messages = [{ id: 1, method: "tools/list" }, { id: 2, method: "tools/call", params: { name: "read_state" } }, { id: 3, method: "tools/call", params: { name: "write_state" } }];
    let out = "";
    await launch(f, node, [SELF, "--mcp", log, state], {
      converse: (child, done) => {
        child.stdout.on("data", (chunk) => (out += chunk).split("\n").length > 3 && done());
        child.stdin.write(messages.map((m) => `${JSON.stringify(m)}\n`).join(""));
      },
    });
    assert.deepEqual(JSON.parse(out.split("\n")[0]).result.tools.map((t) => t.name), ["read_state", "write_state"]);
    assert.equal(fs.readFileSync(state, "utf8"), "mcp-write\n");
    assert.match(fs.readFileSync(log, "utf8"), /"tools\/call","tool":"write_state"/);
  });
  await test("fake provider: a scripted item, searched tools, a named key; values are classified", async () => {
    const provider = await startProvider({ keys: { "the .env key": "a" }, markers: {}, steps: () => ({ item: { type: "tool_search_call", call_id: "s" } }) });
    try {
      const response = await fetch(`${provider.url}/v1/responses`, { method: "POST", headers: { authorization: "Bearer a" }, body: "{}" });
      assert.match(await response.text(), /tool_search_call/);
      assert.equal(provider.requests[0].key, "the .env key");
    } finally {
      await provider.close();
    }
    const input = [{ type: "tool_search_output", tools: [{ type: "namespace", name: "mcp__cxp", tools: [{ name: "read_state" }] }] }];
    assert.deepEqual(searched({ input }), [{ namespace: "mcp__cxp", name: "read_state" }]);
    assert.deepEqual(["", "v", "w"].map((value) => classify(value, { dotenv: "v" })), ["absent", "dotenv", "other"]);
  });
  console.log(`offline-probe selftest: ${results.filter(Boolean).length} of ${results.length} passed`);
  if (results.includes(false)) process.exitCode = 1;
}

const [mode, how] = process.argv.slice(2);
try {
  // The stand-in is a child of the probe: it has no fixtures to clean up.
  if (mode !== "--standin" && mode !== "--mcp") guard();
  if (mode === undefined || /^[1-8]$/.test(mode)) await offline(process.argv.slice(2).map(Number));
  else if (mode === "--selftest") await selftest();
  else if (mode === "--mcp") await mcpServer(how, process.argv[4]);
  else if (mode === "--hold") await hold(how);
  else if (mode === "--standin") await standIn(how, process.argv.slice(4));
  else throw new Error("usage: node offline-probe.mjs [1-8 ... | --selftest]");
} catch (error) {
  console.error(error.message.replaceAll(HERE, "<spike>").replaceAll(OWNER_HOME, "~"));
  process.exitCode = 1;
}
